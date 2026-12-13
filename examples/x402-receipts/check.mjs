// Offline example. The settlement lookup is a synthetic trusted input.
// Never derive that input, the operation ID or the expected order from the SDK.
import assert from "node:assert/strict";
import { decideCapture, createCaptureLedger } from "@minikwave/verification-core";
let leaks = 0;
globalThis.fetch = async () => { leaks++; throw Error("unexpected network"); };
const source = process.argv[2] === "source";
const { withRegister } = await import(source ? "./upstream.mts" : "x402receipts-sdk");
const resource = "https://merchant.invalid/document";
const order = Object.freeze({
  transaction: "tx-42", network: "eip155:8453", asset: "fixture-token",
  amount: "2000000", payTo: "seller", payer: "buyer", resource, method: "GET"
});
const settled = Object.freeze({ ...order, issuedAtMs: 1000, status: "settled" });

async function record(seesChallenge, status = 200) {
  const saved = [], errors = [];
  let requests = 0;
  const wrapped = withRegister(async (url, init) => {
    assert.equal(url, resource);
    requests++;
    if (!init?.headers?.["payment-signature"]) {
      const { network, payTo, asset, amount } = order;
      return Response.json({ accepts: [{ network, payTo, asset, amount }] }, { status: 402 });
    }
    const { transaction, network, payer } = order;
    const encoded = btoa(JSON.stringify({ transaction, network, payer }));
    return new Response("file", { status, headers: { "payment-response": encoded } });
  }, {
    batchSize: 1, endpoint: "https://capture.invalid",
    onError: e => errors.push(e),
    fetchForUpload: async (url, init) => {
      assert.equal(url, "https://capture.invalid/api/v1/receipts");
      saved.push(...JSON.parse(init.body).receipts);
      return Response.json({});
    }
  });
  if (seesChallenge) assert.equal((await wrapped(resource)).status, 402);
  const response = await wrapped(resource, { headers: { "payment-signature": btoa("{}") } });
  assert.equal(response.status, status);
  assert.equal(await response.text(), "file");
  assert.equal(requests, seesChallenge ? 2 : 1);
  assert.deepEqual(errors, []);
  assert.equal(saved.length, 1);
  return saved[0];
}

function check(receipt, statement, policy, ledger, operationId, nowMs = 1100) {
  // A quote alone proves no payment. Match the concrete network and token
  // before mapping its units to a currency. No floats or decimal conversion.
  const reject = reason => ({ mayContinue: false, use: "rejected", failedChecks: [reason] });
  if (statement?.status !== "settled" ||
      Object.keys(order).some(key => order[key] !== statement[key])) return reject("settlement");
  if (!receipt || receipt.delivered !== true || receipt.responseStatus !== 200 ||
      receipt.resource !== order.resource || receipt.method !== order.method ||
      receipt.network !== order.network || receipt.txRef !== order.transaction ||
      receipt.payer !== order.payer) return reject("delivery");
  const quote = [receipt.amountAtomic, receipt.payee, receipt.asset];
  const complete = receipt.amountAtomic === order.amount &&
      receipt.payee === order.payTo && receipt.asset === order.asset;
  if (!complete && !quote.every(x => x == null)) return reject("quote");
  const info = { transactionId: statement.transaction, currency: "USDC", issuedAtMs: statement.issuedAtMs };
  // A new registration UUID is not a new settlement. This fixture models
  // exactly one transfer per transaction in a single merchant ledger.
  const id = JSON.stringify([statement.network, statement.asset, statement.transaction]);
  return decideCapture({
    expectedAmountMinor: order.amount, expectedTransactionId: order.transaction,
    receipt: { ...info, evidenceId: "receipt/" + id, amountMinor: receipt.amountAtomic },
    payment: { ...info, evidenceId: "settlement/" + id, amountMinor: statement.amount }
  }, "USDC", policy, { ledger, operationId, nowMs, maxAgeMs: 500 });
}

const inside = await record(true), repeated = await record(true), outside = await record(false);
const failed = await record(true, 503);
assert.notEqual(inside.id, repeated.id);
assert.equal(inside.amountAtomic, order.amount);
assert.equal(outside.amountAtomic, null);
assert.equal(failed.delivered, false);
const cases = [];
for (const policy of ["receipt-only", "receipt-or-payment"]) {
  const ledger = createCaptureLedger();
  function run(name, expected, r = inside, s = settled, op = "op1", db = ledger, time) {
    const result = check(r, s, policy, db, op, time);
    assert.equal(result.mayContinue, ["first-use", "retry"].includes(expected), name);
    assert.equal(result.use === "rejected" ? result.failedChecks.join(",") : result.use, expected, name);
    cases.push({ policy, name, expected });
  }
  run("quote without settlement", "settlement", inside, null);
  run("pending", "settlement", inside, { ...settled, status: "pending" });
  for (const key of Object.keys(order)) {
    run("wrong settlement " + key, "settlement", inside, { ...settled, [key]: "wrong" });
  }
  run("delivery failed", "delivery", failed);
  for (const key of ["txRef","payer","network","resource","method"]) {
    run("wrong receipt " + key, "delivery", { ...inside, [key]: "wrong" });
  }
  for (const key of ["amountAtomic","payee","asset"]) {
    run("conflicting " + key, "quote", { ...inside, [key]: "wrong" });
    run("incomplete " + key, "quote", { ...inside, [key]: null });
  }
  run("future", "futureEvidence", inside, settled, "op1", ledger, 999);
  run("expired", "staleEvidence", inside, settled, "op1", ledger, 1501);
  run("bound challenge", "first-use");
  run("new SDK id, same operation", "retry", repeated);
  run("new SDK id, new operation", "duplicateEvidence", repeated, settled, "op2");
  const other = createCaptureLedger();
  const strict = policy === "receipt-only";
  run("no observed challenge", strict ? "amount" : "first-use", outside, settled, "op3", other);
  run("no challenge retry", strict ? "amount" : "retry", outside, settled, "op3", other);
  run("no challenge reuse", strict ? "amount" : "duplicateEvidence", outside, settled, "op4", other);
}
assert.equal(leaks, 0);
console.log(JSON.stringify({ sdk: source ? "source" : "npm", uploads: 4, networkCalls: leaks, checks: cases.length, cases }));
