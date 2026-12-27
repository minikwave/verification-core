// Real receipts captured from a local regtest network (bitcoind + 2x lnd).
// See vectors/regtest.v0.json `source` and scripts/regtest-capture.sh.
// Named *.check.mjs so the repo-root `node --test` glob does not pick it up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { verifyReceipt } from './verify.mjs';

const file = JSON.parse(fs.readFileSync(new URL('./vectors/regtest.v0.json', import.meta.url), 'utf8'));

test('regtest vector file: counts and unique ids', () => {
  assert.equal(file.counts.total, file.vectors.length);
  assert.ok(file.vectors.some((v) => v.polarity === 'positive'));
  assert.equal(new Set(file.vectors.map((v) => v.id)).size, file.vectors.length);
});

for (const v of file.vectors) {
  test(`${v.id} ${v.polarity}: ${v.description.slice(0, 70)}`, () => {
    assert.ok(v.invoice.startsWith('lnbcrt'), 'regtest only');
    const r = verifyReceipt(v.invoice, v.preimage, v.expect, v.nowSec ?? undefined);
    assert.equal(r.decision, v.want.decision, JSON.stringify(r));
    assert.deepEqual(r.reasons, v.want.reasons);
    if (v.polarity === 'negative') assert.notEqual(r.decision, 'PASS');
  });
}
