// Run by this example's own `npm test` (node --test ./*.check.mjs).
// Named *.check.mjs so the repo-root `node --test` glob does not pick it up
// (the root test run does not install this example's dependencies).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { verifyReceipt, checkInvoice } from './verify.mjs';

const file = JSON.parse(fs.readFileSync(new URL('./vectors/bolt11.v0.json', import.meta.url), 'utf8'));

test('vector file meets the v0 floor (>=20 total, >=8 negative)', () => {
  assert.ok(file.vectors.length >= 20);
  assert.ok(file.vectors.filter((v) => v.polarity === 'negative').length >= 8);
  assert.equal(file.counts.total, file.vectors.length);
  assert.equal(new Set(file.vectors.map((v) => v.id)).size, file.vectors.length, 'ids unique');
});

for (const v of file.vectors) {
  test(`${v.id} ${v.polarity}: ${v.description.slice(0, 70)}`, () => {
    const r = v.mode === 'receipt'
      ? verifyReceipt(v.invoice, v.preimage, v.expect, v.nowSec ?? undefined)
      : checkInvoice(v.invoice, v.expect, v.nowSec ?? undefined);
    assert.equal(r.decision, v.want.decision, JSON.stringify(r));
    assert.deepEqual(r.reasons, v.want.reasons);
    if (v.polarity === 'negative') assert.notEqual(r.decision, 'PASS');
  });
}

test('deterministic: same input -> byte-identical output across repeated runs', () => {
  const run = () => JSON.stringify(file.vectors.map((v) => v.mode === 'receipt'
    ? verifyReceipt(v.invoice, v.preimage, v.expect, v.nowSec ?? undefined)
    : checkInvoice(v.invoice, v.expect, v.nowSec ?? undefined)));
  assert.equal(run(), run());
});
