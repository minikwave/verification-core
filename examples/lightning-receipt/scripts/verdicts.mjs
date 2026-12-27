#!/usr/bin/env node
// Prints the verifier's verdict for every vector in vectors/bolt11.v0.json as
// one JSON document on stdout. Used by scripts/determinism.sh to compare
// outputs across runs and Node.js versions. Offline; reads no clock.
import fs from 'node:fs';
import { verifyReceipt, checkInvoice } from '../verify.mjs';

const file = JSON.parse(fs.readFileSync(new URL('../vectors/bolt11.v0.json', import.meta.url), 'utf8'));
const verdicts = file.vectors.map((v) => {
  const r = v.mode === 'receipt'
    ? verifyReceipt(v.invoice, v.preimage, v.expect, v.nowSec ?? undefined)
    : checkInvoice(v.invoice, v.expect, v.nowSec ?? undefined);
  return { id: v.id, decision: r.decision, reasons: r.reasons, details: r.details };
});
process.stdout.write(JSON.stringify({ count: verdicts.length, verdicts }, null, 2) + '\n');
