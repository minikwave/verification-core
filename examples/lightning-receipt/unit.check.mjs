import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { verifyReceipt, parseInvoice, REASONS } from './verify.mjs';

const file = JSON.parse(fs.readFileSync(new URL('./vectors/bolt11.v0.json', import.meta.url), 'utf8'));
const pos = file.vectors.find((v) => v.id === 'syn-pos-01');

test('never throws on hostile input', () => {
  for (const bad of [undefined, null, 42, {}, '', 'ln', 'lnbc1', 'x'.repeat(5000), '\u0000']) {
    const r = verifyReceipt(bad, bad, bad, bad);
    assert.equal(r.decision, 'FAIL');
    assert.ok(r.reasons.includes('MALFORMED'));
  }
});

test('invalid expectations FAIL instead of silently passing', () => {
  for (const exp of [{ payee: 'zz' }, { payee: pos.expect.payee, amountMsat: '-1' }, { payee: pos.expect.payee, network: 'mainnet' }]) {
    const r = verifyReceipt(pos.invoice, pos.preimage, exp, pos.nowSec);
    assert.equal(r.decision, 'FAIL');
    assert.ok(r.reasons.includes('EXPECTATION_INVALID'));
  }
  assert.ok(verifyReceipt(pos.invoice, pos.preimage, pos.expect, 1.5).reasons.includes('EXPECTATION_INVALID'));
});

test('payee comparison is case-insensitive hex', () => {
  const r = verifyReceipt(pos.invoice, pos.preimage.toUpperCase(), { payee: pos.expect.payee.toUpperCase() }, pos.nowSec);
  assert.equal(r.decision, 'PASS');
});

test('every reason code used is documented in REASON_CODES.md', () => {
  const doc = fs.readFileSync(new URL('./REASON_CODES.md', import.meta.url), 'utf8');
  for (const code of Object.keys(REASONS)) assert.ok(doc.includes('`' + code + '`'), code);
});

test('parseInvoice exposes recovered payee and payment hash', () => {
  const p = parseInvoice(pos.invoice);
  assert.equal(p.ok, true);
  assert.equal(p.inv.payee, file.sources.synthetic.keyA.pubkey);
  assert.equal(p.inv.network, 'regtest');
  assert.equal(p.inv.amountMsat, '1000000');
});

test('CLI prints JSON and exits 0/1/2 for PASS/FAIL/ABSTAIN', () => {
  const cli = new URL('./cli.mjs', import.meta.url).pathname;
  const run = (args) => {
    try { return { code: 0, out: execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8' }) }; }
    catch (e) { return { code: e.status, out: e.stdout }; }
  };
  const ok = run(['--invoice', pos.invoice, '--preimage', pos.preimage, '--payee', pos.expect.payee, '--amount-msat', '1000000', '--network', 'regtest', '--now', String(pos.nowSec)]);
  assert.equal(ok.code, 0);
  assert.equal(JSON.parse(ok.out).decision, 'PASS');
  const bad = run(['--invoice', pos.invoice, '--preimage', '00'.repeat(32), '--payee', pos.expect.payee, '--now', String(pos.nowSec)]);
  assert.equal(bad.code, 1);
  assert.deepEqual(JSON.parse(bad.out).reasons, ['PREIMAGE_MISMATCH']);
  const abs = run(['--invoice', pos.invoice, '--preimage', pos.preimage, '--now', String(pos.nowSec)]);
  assert.equal(abs.code, 2);
  assert.equal(run(['--bogus']).code, 64);
});
