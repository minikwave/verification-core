// Minimal BOLT11 *writer* used only to generate synthetic test vectors.
// Not part of the verifier. Signs with a caller-supplied throwaway key.

import { sha256 } from '@noble/hashes/sha2.js';
import { hmac } from '@noble/hashes/hmac.js';
import * as secp from '@noble/secp256k1';

secp.hashes.sha256 = sha256;
secp.hashes.hmacSha256 = (key, msg) => hmac(sha256, key, msg);

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= GEN[i];
  }
  return chk;
}
const hrpExpand = (hrp) => [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];

export function bech32Encode(hrp, words) {
  const mod = polymod([...hrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const cs = [];
  for (let i = 0; i < 6; i++) cs.push((mod >> (5 * (5 - i))) & 31);
  return hrp + '1' + [...words, ...cs].map((w) => CHARSET[w]).join('');
}

export function bytesToWords(bytes) {
  let acc = 0, bits = 0;
  const out = [];
  for (const b of bytes) {
    acc = (acc << 8) | b; bits += 8;
    while (bits >= 5) { bits -= 5; out.push((acc >> bits) & 31); }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out.push((acc << (5 - bits)) & 31);
  return out;
}

export function wordsToBytesPadded(words) {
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

const intToWords = (n, len) => {
  const out = new Array(len).fill(0);
  for (let i = len - 1; i >= 0; i--) { out[i] = n % 32; n = Math.floor(n / 32); }
  return out;
};
const minimalIntWords = (n) => {
  const out = [];
  do { out.unshift(n % 32); n = Math.floor(n / 32); } while (n > 0);
  return out;
};
const tag = (letter, words) => [CHARSET.indexOf(letter), ...intToWords(words.length, 2), ...words];

/** Feature bits -> minimal word vector (bit 0 = LSB of last word). */
export function featureWords(bits) {
  const max = Math.max(...bits);
  const len = Math.floor(max / 5) + 1;
  const w = new Array(len).fill(0);
  for (const b of bits) w[len - 1 - Math.floor(b / 5)] |= 1 << (b % 5);
  return w;
}

/**
 * @param {object} o
 * @param {string} o.prefix 'bc' | 'tb' | 'tbs' | 'bcrt'
 * @param {string} [o.amount] HRP amount e.g. '10u'
 * @param {number} o.timestamp
 * @param {Uint8Array} o.paymentHash 32 bytes
 * @param {Uint8Array} o.paymentSecret 32 bytes
 * @param {string} [o.description]
 * @param {Uint8Array} [o.descriptionHash]
 * @param {number} [o.expiry]
 * @param {number[]} [o.features]
 * @param {boolean} [o.includePayee] add `n` field
 * @param {Uint8Array} o.secretKey
 */
export function encodeInvoice(o) {
  const hrp = 'ln' + o.prefix + (o.amount || '');
  let words = intToWords(o.timestamp, 7);
  words = words.concat(tag('p', bytesToWords(o.paymentHash)));
  words = words.concat(tag('s', bytesToWords(o.paymentSecret)));
  if (o.description !== undefined) words = words.concat(tag('d', bytesToWords(new TextEncoder().encode(o.description))));
  if (o.descriptionHash) words = words.concat(tag('h', bytesToWords(o.descriptionHash)));
  if (o.expiry !== undefined) words = words.concat(tag('x', minimalIntWords(o.expiry)));
  if (o.includePayee) words = words.concat(tag('n', bytesToWords(secp.getPublicKey(o.secretKey, true))));
  words = words.concat(tag('9', featureWords(o.features || [8, 14])));

  const msg = sha256(new Uint8Array([...new TextEncoder().encode(hrp), ...wordsToBytesPadded(words)]));
  const rec = secp.sign(msg, o.secretKey, { prehash: false, format: 'recovered', lowS: true });
  const sig = new Uint8Array([...rec.slice(1), rec[0]]); // noble: recid||r||s -> BOLT11: r||s||recid
  return bech32Encode(hrp, words.concat(bytesToWords(sig)));
}

/** Flip one byte of the 65-byte signature and re-checksum (so bech32 stays valid). */
export function flipSignatureByte(invoice, byteIndex) {
  const lower = invoice.toLowerCase();
  const sep = lower.lastIndexOf('1');
  const hrp = lower.slice(0, sep);
  const words = [...lower.slice(sep + 1, -6)].map((c) => CHARSET.indexOf(c));
  const sigWords = words.slice(-104);
  // words -> 65 bytes (520 bits exactly)
  let acc = 0n;
  for (const w of sigWords) acc = (acc << 5n) | BigInt(w);
  const bytes = [];
  for (let i = 64; i >= 0; i--) bytes.push(Number((acc >> BigInt(i * 8)) & 0xffn));
  bytes[byteIndex] ^= 0x01;
  return bech32Encode(hrp, words.slice(0, -104).concat(bytesToWords(bytes)));
}

export const publicKeyHex = (sk) => Buffer.from(secp.getPublicKey(sk, true)).toString('hex');
