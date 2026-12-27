#!/usr/bin/env node
// ln-verify: offline BOLT11 receipt check. Prints one JSON object.
// Exit codes: 0 PASS, 1 FAIL, 2 ABSTAIN, 64 usage error.
import { parseArgs } from 'node:util';
import { verifyReceipt } from './verify.mjs';

let values;
try {
  ({ values } = parseArgs({
    options: {
      invoice: { type: 'string' },
      preimage: { type: 'string' },
      payee: { type: 'string' },
      'amount-msat': { type: 'string' },
      network: { type: 'string' },
      now: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  }));
} catch (e) {
  process.stderr.write(`${e.message}\n`);
  process.exit(64);
}
if (values.help || !values.invoice || !values.preimage) {
  process.stderr.write('usage: node cli.mjs --invoice <bolt11> --preimage <64 hex> [--payee <33-byte hex>] [--amount-msat N] [--network bitcoin|testnet|signet|regtest|simnet] [--now <unix seconds>]\n');
  process.exit(values.help ? 0 : 64);
}
const expect = {};
if (values.payee) expect.payee = values.payee;
if (values['amount-msat']) expect.amountMsat = values['amount-msat'];
if (values.network) expect.network = values.network;
const now = values.now === undefined ? undefined : (/^\d+$/.test(values.now) ? Number(values.now) : NaN);

const r = verifyReceipt(values.invoice, values.preimage, expect, now);
process.stdout.write(JSON.stringify({ decision: r.decision, reasons: r.reasons, details: r.details }, null, 2) + '\n');
process.exit(r.decision === 'PASS' ? 0 : r.decision === 'FAIL' ? 1 : 2);
