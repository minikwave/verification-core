#!/usr/bin/env node
// Regenerates vectors/bolt11.v0.json. Offline and deterministic (RFC6979 signing,
// fixed timestamps, keys/preimages derived from public labels).
// Expected outcomes below are written by hand from the BOLT #11 rules and the
// intent of each case; they are NOT computed by running the verifier.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { sha256 } from '@noble/hashes/sha2.js';
import { encodeInvoice, flipSignatureByte, publicKeyHex } from './gen/encode.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const hex = (u8) => Buffer.from(u8).toString('hex');
const label = (s) => sha256(new TextEncoder().encode(s));

// ---- Upstream BOLT #11 spec examples ---------------------------------------
const SPEC_COMMIT = '191462825ae341f0a27098765c075f01ca9bc6c2';
const SPEC_PAYEE = '03e7156ae33b0a208d0744199163177e909e80176e55d97a2f221ede0f934dd9ad';
const upstream = JSON.parse(fs.readFileSync(path.join(here, 'vectors/upstream/bolt11-invoice-test.json'), 'utf8'));

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function rawTimestamp(inv) {
  const l = inv.toLowerCase();
  const i = l.lastIndexOf('1');
  if (i < 0) return 1496314658;
  let t = 0;
  for (const c of l.slice(i + 1, i + 8)) { const v = CHARSET.indexOf(c); if (v < 0) return 1496314658; t = t * 32 + v; }
  return t;
}

// index -> expected result (decision, reasons)
const SPEC_WANT = {
  0: ['ABSTAIN', ['AMOUNT_UNSPECIFIED']],
  15: ['ABSTAIN', ['AMOUNT_UNSPECIFIED']],
  16: ['FAIL', ['UNKNOWN_REQUIRED_FEATURE']],
  17: ['FAIL', ['FIELD_INVALID']],
  18: ['FAIL', ['FIELD_INVALID']],
  19: ['FAIL', ['FIELD_INVALID']],
  20: ['FAIL', ['FIELD_INVALID']],
  21: ['FAIL', ['FIELD_INVALID']],
  22: ['FAIL', ['MALFORMED']],
  23: ['FAIL', ['MALFORMED']],
  24: ['FAIL', ['MALFORMED']],
  25: ['FAIL', ['SIGNATURE_INVALID']],
  26: ['FAIL', ['MALFORMED']],
  27: ['FAIL', ['MALFORMED']],
  28: ['FAIL', ['MALFORMED']],
  29: ['FAIL', ['FIELD_INVALID']],
  // This upstream vector also carries a second `s` field, so it trips both rules.
  30: ['FAIL', ['FIELD_INVALID', 'SIGNATURE_INVALID']],
};

const spec = upstream.map((t, i) => {
  const [decision, reasons] = SPEC_WANT[i] || ['PASS', []];
  if ((decision !== 'FAIL') !== t.valid) throw new Error(`spec want/valid disagree at ${i}`);
  return {
    id: `spec-${String(i).padStart(2, '0')}`,
    source: 'bolt11-spec',
    mode: 'invoice',
    polarity: t.valid ? 'positive' : 'negative',
    description: t.description,
    invoice: t.invoice,
    expect: { payee: SPEC_PAYEE },
    nowSec: rawTimestamp(t.invoice),
    want: { decision, reasons },
  };
});

// ---- Synthetic receipts (throwaway keys, known preimages) ------------------
const KEY_A_LABEL = 'verification-core/lightning-receipt SYNTHETIC TEST KEY A v0 - not a real node';
const KEY_B_LABEL = 'verification-core/lightning-receipt SYNTHETIC TEST KEY B v0 - not a real node';
const skA = label(KEY_A_LABEL);
const skB = label(KEY_B_LABEL);
const PAYEE_A = publicKeyHex(skA);
const PAYEE_B = publicKeyHex(skB);
const TS = 1767225600; // 2026-01-01T00:00:00Z, fixed
const secret = label('synthetic payment_secret v0');

function mk(name, opts) {
  const preimage = label(`synthetic preimage ${name}`);
  const invoice = encodeInvoice({
    prefix: 'bcrt', timestamp: TS, description: `synthetic ${name}`, paymentSecret: secret,
    secretKey: skA, ...opts, paymentHash: sha256(preimage),
  });
  return { invoice, preimage: hex(preimage) };
}

const base = mk('base', { amount: '10u' }); // 1000 sat = 1_000_000 msat
const main = mk('mainnet', { prefix: 'bc', amount: '2500u' });
const withN = mk('n-field', { prefix: 'tb', amount: '1m', includePayee: true });
const amountless = mk('amountless', {});
const signet = mk('signet', { prefix: 'tbs', amount: '500n', expiry: 86400 });
const hashed = mk('desc-hash', { amount: '20u', description: undefined, descriptionHash: label('a long description') });
const byB = mk('key-b', { amount: '10u', secretKey: skB });
const unkFeature = mk('unknown-feature', { amount: '10u', features: [8, 14, 102] });
const oddFeature = mk('odd-feature', { amount: '10u', features: [8, 14, 103] });

const S = (id, polarity, description, v, expect, nowSec, decision, reasons, extra = {}) => ({
  id, source: 'synthetic', mode: 'receipt', polarity, description,
  invoice: v.invoice, preimage: v.preimage, expect, nowSec, want: { decision, reasons }, ...extra,
});
const exA = (o = {}) => ({ payee: PAYEE_A, ...o });

const synthetic = [
  S('syn-pos-01', 'positive', 'regtest 1000 sat, all expectations pinned', base, exA({ amountMsat: '1000000', network: 'regtest' }), TS + 60, 'PASS', []),
  S('syn-pos-02', 'positive', 'mainnet prefix, amount from invoice only', main, exA({ network: 'bitcoin' }), TS + 10, 'PASS', []),
  S('syn-pos-03', 'positive', 'testnet with explicit n field (verify, not recover)', withN, exA({ amountMsat: '100000000', network: 'testnet' }), TS + 1, 'PASS', []),
  S('syn-pos-04', 'positive', 'amountless invoice, caller supplies amount', amountless, exA({ amountMsat: '42000' }), TS + 5, 'PASS', ['AMOUNT_FROM_CALLER']),
  S('syn-pos-05', 'positive', 'signet, x=86400, inside window', signet, exA({ amountMsat: '50000', network: 'signet' }), TS + 80000, 'PASS', []),
  S('syn-pos-06', 'positive', 'description hash (h) instead of d', hashed, exA({ amountMsat: '2000000' }), TS + 1, 'PASS', []),
  S('syn-pos-07', 'positive', 'same as pos-01 but all upper case', { ...base, invoice: base.invoice.toUpperCase() }, exA({ amountMsat: '1000000' }), TS + 60, 'PASS', []),
  S('syn-pos-08', 'positive', 'expiry boundary: now == timestamp + 3600', base, exA(), TS + 3600, 'PASS', []),
  S('syn-pos-09', 'positive', 'unknown odd feature bit is ignored', oddFeature, exA(), TS + 1, 'PASS', []),

  S('syn-neg-01', 'negative', 'wrong preimage', { ...base, preimage: hex(label('not the preimage')) }, exA(), TS + 60, 'FAIL', ['PREIMAGE_MISMATCH']),
  S('syn-neg-02', 'negative', 'flipped signature byte (s), re-checksummed: recovers another key', { ...base, invoice: flipSignatureByte(base.invoice, 40) }, exA(), TS + 60, 'FAIL', ['PAYEE_MISMATCH']),
  S('syn-neg-03', 'negative', 'flipped signature byte with n field: verify fails', { ...withN, invoice: flipSignatureByte(withN.invoice, 40) }, exA(), TS + 1, 'FAIL', ['SIGNATURE_INVALID']),
  S('syn-neg-04', 'negative', 'expired: now == timestamp + 3601 (default expiry)', base, exA(), TS + 3601, 'FAIL', ['EXPIRED']),
  S('syn-neg-05', 'negative', 'wrong network: regtest invoice, bitcoin expected', base, exA({ network: 'bitcoin' }), TS + 60, 'FAIL', ['NETWORK_MISMATCH']),
  S('syn-neg-06', 'negative', 'amount mismatch', base, exA({ amountMsat: '999000' }), TS + 60, 'FAIL', ['AMOUNT_MISMATCH']),
  S('syn-neg-07', 'negative', 'payee mismatch: signed by key B, key A expected', byB, exA(), TS + 60, 'FAIL', ['PAYEE_MISMATCH']),
  S('syn-neg-08', 'negative', 'malformed: truncated invoice', { ...base, invoice: base.invoice.slice(0, -10) }, exA(), TS + 60, 'FAIL', ['MALFORMED']),
  S('syn-neg-09', 'negative', 'amountless invoice without expected amount', amountless, exA(), TS + 5, 'ABSTAIN', ['AMOUNT_UNSPECIFIED']),
  S('syn-neg-10', 'negative', 'payee not pinned: anyone can mint invoice+preimage', base, {}, TS + 60, 'ABSTAIN', ['PAYEE_NOT_PINNED']),
  S('syn-neg-11', 'negative', 'claimed settle time before invoice timestamp', base, exA(), TS - 1, 'FAIL', ['TIMESTAMP_IN_FUTURE']),
  S('syn-neg-12', 'negative', 'preimage not 32-byte hex', { ...base, preimage: base.preimage.slice(0, 63) }, exA(), TS + 60, 'FAIL', ['PREIMAGE_MALFORMED']),
  S('syn-neg-13', 'negative', 'no clock supplied', base, exA(), null, 'ABSTAIN', ['EXPIRY_UNCHECKED']),
  S('syn-neg-14', 'negative', 'unknown even feature bit 102', unkFeature, exA(), TS + 1, 'FAIL', ['UNKNOWN_REQUIRED_FEATURE']),
  S('syn-neg-15', 'negative', 'payee mismatch on a valid key-B receipt even with right preimage', byB, { payee: PAYEE_A, amountMsat: '1000000' }, TS + 60, 'FAIL', ['PAYEE_MISMATCH']),
];

const vectors = [...spec, ...synthetic];
const out = {
  name: 'bolt11-receipt-vectors',
  version: 'v0',
  sources: {
    'bolt11-spec': {
      document: 'https://github.com/lightning/bolts/blob/master/11-payment-encoding.md',
      file: `https://github.com/lightning/bolts/blob/${SPEC_COMMIT}/bolt11/invoice-test.json`,
      commit: SPEC_COMMIT,
      note: 'Invoices copied verbatim. Signed by the spec\'s published example key; payee ' + SPEC_PAYEE + '. Evaluated in invoice mode (no preimage is published), nowSec = invoice timestamp.',
    },
    synthetic: {
      note: 'Generated by gen-vectors.mjs with THROWAWAY keys derived as sha256(label). They control no funds and are not real nodes. Preimages are sha256("synthetic preimage <name>").',
      keyA: { label: KEY_A_LABEL, pubkey: PAYEE_A },
      keyB: { label: KEY_B_LABEL, pubkey: PAYEE_B },
      timestamp: TS,
    },
  },
  counts: {
    total: vectors.length,
    positive: vectors.filter((v) => v.polarity === 'positive').length,
    negative: vectors.filter((v) => v.polarity === 'negative').length,
    spec: spec.length,
    synthetic: synthetic.length,
  },
  vectors,
};

fs.writeFileSync(path.join(here, 'vectors/bolt11.v0.json'), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out.counts));
