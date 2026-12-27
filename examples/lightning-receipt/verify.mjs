// Lightning BOLT11 receipt verifier (spike, v0).
//
// Pure, offline, deterministic: no network, no clock reads, no randomness.
// Decoding is delegated to `light-bolt11-decoder`; the strict BOLT #11 reader
// rules the decoder does not enforce (field lengths, duplicate p/s, d/h rule,
// unknown even feature bits, signature validity) are checked here with
// `@noble/secp256k1` and `@noble/hashes`.

import { createRequire } from 'node:module';
import { sha256 } from '@noble/hashes/sha2.js';
import { hmac } from '@noble/hashes/hmac.js';
import * as secp from '@noble/secp256k1';

const require = createRequire(import.meta.url);
const bolt11 = require('light-bolt11-decoder');

// noble v3 needs sync hash providers for its synchronous API.
secp.hashes.sha256 = sha256;
secp.hashes.hmacSha256 = (key, msg) => hmac(sha256, key, msg);

export const DECISION = Object.freeze({ PASS: 'PASS', FAIL: 'FAIL', ABSTAIN: 'ABSTAIN' });

// Reason codes and the decision each one forces. See REASON_CODES.md.
export const REASONS = Object.freeze({
  MALFORMED: 'FAIL',
  FIELD_INVALID: 'FAIL',
  UNKNOWN_REQUIRED_FEATURE: 'FAIL',
  SIGNATURE_INVALID: 'FAIL',
  PREIMAGE_MALFORMED: 'FAIL',
  PREIMAGE_MISMATCH: 'FAIL',
  PAYEE_MISMATCH: 'FAIL',
  NETWORK_MISMATCH: 'FAIL',
  AMOUNT_MISMATCH: 'FAIL',
  EXPIRED: 'FAIL',
  TIMESTAMP_IN_FUTURE: 'FAIL',
  EXPECTATION_INVALID: 'FAIL',
  PAYEE_NOT_PINNED: 'ABSTAIN',
  AMOUNT_UNSPECIFIED: 'ABSTAIN',
  EXPIRY_UNCHECKED: 'ABSTAIN',
  AMOUNT_FROM_CALLER: 'INFO',
});

export const NETWORKS = Object.freeze({
  bc: 'bitcoin',
  tb: 'testnet',
  tbs: 'signet',
  bcrt: 'regtest',
  sb: 'simnet',
});

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const DEFAULT_EXPIRY_SEC = 3600; // BOLT #11 default when no `x` field.
const FIXED_LENGTHS = { p: 52, h: 52, s: 52, n: 53 }; // in 5-bit words
// BOLT #9 features whose context includes `9` (invoice), plus ASSUMED ones
// that invoices commonly set. Unknown *even* bits must fail; unknown odd bits are ignored.
const KNOWN_FEATURE_BITS = new Set([8, 9, 14, 15, 16, 17, 24, 25, 36, 37, 48, 49]);
const CURVE_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const toHex = (u8) => Buffer.from(u8).toString('hex');
const fromHex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const isHex = (s, bytes) => typeof s === 'string' && s.length === bytes * 2 && /^[0-9a-f]+$/i.test(s);

/** 5-bit words -> bytes, zero-padding the final byte (used for the signing preimage). */
function wordsToBytesPadded(words) {
  let acc = 0, bits = 0;
  const out = [];
  for (const w of words) {
    acc = (acc << 5) | w; bits += 5;
    while (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff); }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out.push((acc << (8 - bits)) & 0xff);
  return Uint8Array.from(out);
}

/** 5-bit words -> bytes, dropping trailing padding bits (used for field values). */
function wordsToBytesTrunc(words) {
  let acc = 0, bits = 0;
  const out = [];
  for (const w of words) {
    acc = (acc << 5) | w; bits += 5;
    while (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff); }
    acc &= (1 << bits) - 1;
  }
  return Uint8Array.from(out);
}

const lettersToWords = (s) => [...s].map((c) => {
  const i = CHARSET.indexOf(c);
  if (i < 0) throw new Error('bad bech32 char');
  return i;
});

function finish(codes, details) {
  const uniq = [...new Set(codes)];
  const order = { FAIL: 0, ABSTAIN: 1, INFO: 2 };
  uniq.sort((a, b) => order[REASONS[a]] - order[REASONS[b]] || (a < b ? -1 : a > b ? 1 : 0));
  let decision = DECISION.PASS;
  if (uniq.some((c) => REASONS[c] === 'FAIL')) decision = DECISION.FAIL;
  else if (uniq.some((c) => REASONS[c] === 'ABSTAIN')) decision = DECISION.ABSTAIN;
  return { decision, reasons: uniq, details };
}

/**
 * Decode and strictly validate a BOLT11 invoice. Never throws.
 * @returns {{ok: true, inv: object} | {ok: false, codes: string[], error: string}}
 */
export function parseInvoice(invoice) {
  if (typeof invoice !== 'string' || invoice.length === 0) {
    return { ok: false, codes: ['MALFORMED'], error: 'invoice must be a non-empty string' };
  }
  let decoded;
  try {
    decoded = bolt11.decode(invoice); // checks bech32 checksum/case, hrp, amount, network
  } catch (e) {
    return { ok: false, codes: ['MALFORMED'], error: String(e && e.message || e) };
  }

  const lower = invoice.toLowerCase();
  const sep = lower.lastIndexOf('1');
  const hrp = lower.slice(0, sep);
  const dataLetters = lower.slice(sep + 1, -6); // drop checksum
  // 7 words timestamp + 104 words signature is the minimum data part.
  if (dataLetters.length < 7 + 104) {
    return { ok: false, codes: ['MALFORMED'], error: 'data part too short' };
  }

  const sec = (name) => decoded.sections.find((s) => s.name === name);
  const networkPrefix = sec('coin_network').letters;
  const amountSec = sec('amount');
  const timestamp = sec('timestamp').value;

  // Walk tagged fields from the decoder's own section boundaries.
  const tagged = decoded.sections.filter((s) => typeof s.tag === 'string' && s.letters && s.letters.length >= 3);
  const fieldErrors = [];
  const fields = { p: [], s: [], h: [], d: [], n: [], x: [], 9: [] };
  for (const s of tagged) {
    const t = s.tag;
    const words = lettersToWords(s.letters.slice(3));
    if (t in FIXED_LENGTHS && words.length !== FIXED_LENGTHS[t]) {
      fieldErrors.push(`${t} field has data_length ${words.length}, expected ${FIXED_LENGTHS[t]}`);
      continue;
    }
    if (t in fields) fields[t].push({ words, value: s.value });
  }
  if (fields.p.length !== 1) fieldErrors.push(`expected exactly one p field, found ${fields.p.length}`);
  if (fields.s.length !== 1) fieldErrors.push(`expected exactly one s field, found ${fields.s.length}`);
  if (fields.d.length + fields.h.length !== 1) fieldErrors.push('expected exactly one of d or h');
  for (const d of fields.d) {
    try { new TextDecoder('utf-8', { fatal: true }).decode(wordsToBytesTrunc(d.words)); }
    catch { fieldErrors.push('d field is not valid UTF-8'); }
  }

  // Feature bits: bit 0 is the least-significant bit of the last word.
  const unknownEven = [];
  for (const f of fields[9]) {
    const w = f.words;
    for (let i = 0; i < w.length; i++) {
      for (let b = 0; b < 5; b++) {
        if ((w[w.length - 1 - i] >> b) & 1) {
          const bit = i * 5 + b;
          if (bit % 2 === 0 && !KNOWN_FEATURE_BITS.has(bit)) unknownEven.push(bit);
        }
      }
    }
  }

  // Signature over sha256(hrp || data-without-signature, zero padded).
  const allWords = lettersToWords(dataLetters);
  const sigBytes = wordsToBytesTrunc(allWords.slice(-104)); // 65 bytes
  const signedWords = allWords.slice(0, -104);
  const msgHash = sha256(new Uint8Array([...new TextEncoder().encode(hrp), ...wordsToBytesPadded(signedWords)]));
  const rs = sigBytes.slice(0, 64);
  const recid = sigBytes[64];
  const s = BigInt('0x' + toHex(rs.slice(32)));
  let payee = null;
  let sigError = null;
  const nField = fields.n[0];
  try {
    if (nField) {
      const pub = wordsToBytesTrunc(nField.words);
      if (s > CURVE_N / 2n) sigError = 'high-S signature with n field';
      else if (!secp.verify(rs, msgHash, pub, { prehash: false, lowS: true })) sigError = 'signature does not verify against n field';
      else payee = toHex(pub);
    } else {
      if (recid > 3) throw new Error('recovery id out of range');
      // BOLT #11: without `n`, accept high-S. Following the spec's
      // "Public-key recovery with high-S signature" vector, a high-S value is
      // normalised to N - s (recovery id unchanged) before recovery.
      let rsNorm = rs;
      if (s > CURVE_N / 2n && s < CURVE_N) {
        rsNorm = new Uint8Array([...rs.slice(0, 32), ...fromHex((CURVE_N - s).toString(16).padStart(64, '0'))]);
      }
      const rec = new Uint8Array([recid, ...rsNorm]);
      payee = toHex(secp.recoverPublicKey(rec, msgHash, { prehash: false }));
    }
  } catch (e) {
    sigError = 'signature not recoverable: ' + String(e && e.message || e);
  }

  const codes = [];
  if (fieldErrors.length) codes.push('FIELD_INVALID');
  if (unknownEven.length) codes.push('UNKNOWN_REQUIRED_FEATURE');
  if (sigError) codes.push('SIGNATURE_INVALID');
  if (codes.length) {
    return { ok: false, codes, error: [...fieldErrors, unknownEven.length ? `unknown even feature bits ${unknownEven.join(',')}` : null, sigError].filter(Boolean).join('; ') };
  }

  const expiryField = fields.x[0];
  return {
    ok: true,
    inv: {
      network: NETWORKS[networkPrefix],
      networkPrefix,
      amountMsat: amountSec ? String(amountSec.value) : null,
      timestamp,
      expirySec: expiryField ? expiryField.value : DEFAULT_EXPIRY_SEC,
      paymentHash: fields.p[0].value,
      payee,
      payeeSource: nField ? 'n-field' : 'recovered',
    },
  };
}

/** Invoice-level checks only (no preimage). */
export function checkInvoice(invoice, expect = {}, nowSec) {
  return evaluate(invoice, null, expect, nowSec, false);
}

/**
 * Verify a Lightning payment receipt: a BOLT11 invoice plus the 32-byte preimage.
 * @param {string} invoice BOLT11 payment request
 * @param {string} preimageHex 64 hex chars
 * @param {{payee?: string, amountMsat?: string|number|bigint, network?: string}} expect
 * @param {number} [nowSec] unix seconds the caller asserts the payment settled at
 * @returns {{decision: 'PASS'|'FAIL'|'ABSTAIN', reasons: string[], details: object}}
 */
export function verifyReceipt(invoice, preimageHex, expect = {}, nowSec) {
  return evaluate(invoice, preimageHex, expect, nowSec, true);
}

function evaluate(invoice, preimageHex, expect, nowSec, withPreimage) {
  expect = expect || {};
  const codes = [];
  const parsed = parseInvoice(invoice);
  if (!parsed.ok) return finish(parsed.codes, { error: parsed.error });
  const inv = parsed.inv;
  const details = { ...inv };

  // Expectation sanity.
  let expAmount = null;
  if (expect.amountMsat !== undefined && expect.amountMsat !== null) {
    if (!/^\d+$/.test(String(expect.amountMsat))) codes.push('EXPECTATION_INVALID');
    else expAmount = String(BigInt(String(expect.amountMsat)));
  }
  if (expect.payee !== undefined && expect.payee !== null && !isHex(expect.payee, 33)) codes.push('EXPECTATION_INVALID');
  if (expect.network !== undefined && expect.network !== null && !Object.values(NETWORKS).includes(expect.network)) codes.push('EXPECTATION_INVALID');
  if (nowSec !== undefined && nowSec !== null && !(Number.isSafeInteger(nowSec) && nowSec >= 0)) codes.push('EXPECTATION_INVALID');

  // Preimage.
  if (withPreimage) {
    if (!isHex(preimageHex, 32)) codes.push('PREIMAGE_MALFORMED');
    else if (toHex(sha256(fromHex(preimageHex))) !== inv.paymentHash) codes.push('PREIMAGE_MISMATCH');
  }

  // Payee.
  if (isHex(expect.payee, 33)) {
    if (expect.payee.toLowerCase() !== inv.payee) codes.push('PAYEE_MISMATCH');
  } else if (expect.payee === undefined || expect.payee === null) {
    codes.push('PAYEE_NOT_PINNED');
  }

  // Network.
  if (expect.network && Object.values(NETWORKS).includes(expect.network) && expect.network !== inv.network) {
    codes.push('NETWORK_MISMATCH');
  }

  // Amount.
  if (inv.amountMsat === null) {
    if (expAmount === null) codes.push('AMOUNT_UNSPECIFIED');
    else codes.push('AMOUNT_FROM_CALLER');
  } else if (expAmount !== null && expAmount !== inv.amountMsat) {
    codes.push('AMOUNT_MISMATCH');
  }

  // Expiry window: timestamp <= nowSec <= timestamp + expiry.
  if (Number.isSafeInteger(nowSec) && nowSec >= 0) {
    if (nowSec < inv.timestamp) codes.push('TIMESTAMP_IN_FUTURE');
    else if (nowSec > inv.timestamp + inv.expirySec) codes.push('EXPIRED');
  } else if (nowSec === undefined || nowSec === null) {
    codes.push('EXPIRY_UNCHECKED');
  }

  return finish(codes, details);
}
