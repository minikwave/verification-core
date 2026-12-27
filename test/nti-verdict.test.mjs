import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as v1 from "@minikwave/verification-core";
import { createCaptureLedger, decideCapture } from "@minikwave/verification-core/verdict";

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const suite = read("../conformance/hold-vs-block-v1/cases.json");
const { nowMs, maxAgeMs } = suite.policy;
const v1Fields = ({ mayContinue, failedChecks, use }) => use === undefined ? { mayContinue, failedChecks } : { mayContinue, failedChecks, use };

test("NTI uibc-eight: verdict matches the NTI gate for 8/8 cases", () => {
  const { record, expected, cases } = suite.nti;
  const gate = { ACCEPT_EVIDENCE_ONLY: "PASS", HOLD: "REVIEW", REFUSE: "BLOCK" };
  let matched = 0;
  for (const c of cases) {
    const receipt = c.finalVerdict === "FAIL" ? false
      : c.finalVerdict === "PASS" && c.signerIdentity === "established" ? record : null;
    const d = decideCapture({ ...expected, receipt }, suite.currency, "receipt-or-payment",
      { operationId: `op-${c.id}`, nowMs, maxAgeMs, ledger: createCaptureLedger() });
    assert.equal(d.verdict, c.verdict, c.id);
    assert.equal(d.verdict, gate[c.ntiGate], c.id);
    assert.equal(d.mayContinue, c.verdict === "PASS", c.id);
    assert.equal(d.evaluatedAtMs, nowMs);
    assert.equal(d.maxAgeMs, maxAgeMs);
    matched += 1;
  }
  assert.equal(matched, 8);
});

test("verdict entry keeps v1 mayContinue, failedChecks and use for every post-capture-v1 case", () => {
  const dir = "../conformance/post-capture-v1/";
  let n = 0;
  for (const name of ["cases.json", "binding-cases.json", "reuse-cases.json"]) {
    for (const { id, input } of read(dir + name).cases) {
      for (const policy of ["receipt-or-payment", "receipt-only"]) {
        if (!input.attempts) {
          const d = decideCapture(input, "USD", policy);
          assert.deepEqual(v1Fields(d), v1.decideCapture(input, "USD", policy), `${policy}/${id}`);
          assert.equal(d.verdict === "PASS", d.mayContinue);
        } else {
          const [a, b] = [createCaptureLedger(), v1.createCaptureLedger()];
          for (const { capture, operationId, nowMs, maxAgeMs } of input.attempts) {
            const d = decideCapture(capture, "USD", policy, { operationId, nowMs, maxAgeMs, ledger: a });
            assert.deepEqual(v1Fields(d), v1.decideCapture(capture, "USD", policy, { operationId, nowMs, maxAgeMs, ledger: b }), `${policy}/${id}`);
            assert.equal(d.verdict === "PASS", d.mayContinue);
          }
        }
        n += 1;
      }
    }
  }
  assert.equal(n, 104);
});

test("missing evidence holds (REVIEW); contradicting evidence blocks (BLOCK)", () => {
  const base = { expectedAmountMinor: "200", expectedTransactionId: "cap-A" };
  const ctx = () => ({ operationId: "op", nowMs: 1050, maxAgeMs: 100, ledger: createCaptureLedger() });
  const rec = { transactionId: "cap-A", amountMinor: "200", currency: "USD", evidenceId: "ev-1", issuedAtMs: 1000 };
  assert.equal(decideCapture({ ...base, receipt: rec }, "USD", "receipt-only", ctx()).verdict, "PASS");
  assert.equal(decideCapture({ ...base, receipt: null }, "USD", "receipt-only", ctx()).verdict, "REVIEW");
  assert.equal(decideCapture({ ...base, receipt: { ...rec, amountMinor: null } }, "USD", "receipt-only", ctx()).verdict, "REVIEW");
  assert.equal(decideCapture({ ...base, receipt: { ...rec, amountMinor: "201" } }, "USD", "receipt-only", ctx()).verdict, "BLOCK");
  assert.equal(decideCapture({ ...base, receipt: { ...rec, transactionId: "cap-B" } }, "USD", "receipt-only", ctx()).verdict, "BLOCK");
  assert.equal(decideCapture({ ...base, receipt: { ...rec, currency: "EUR" } }, "USD", "receipt-only", ctx()).verdict, "BLOCK");
  const stale = decideCapture({ ...base, receipt: rec }, "USD", "receipt-only", { ...ctx(), nowMs: 1101 });
  assert.deepEqual([stale.verdict, stale.failedChecks, stale.evaluatedAtMs], ["REVIEW", ["staleEvidence"], 1101]);
  assert.equal(decideCapture({ ...base, receipt: rec }, "USD", "receipt-only", { ...ctx(), nowMs: 999 }).verdict, "BLOCK");
  const missingCtx = decideCapture({ ...base, receipt: rec }, "USD", "receipt-only");
  assert.deepEqual([missingCtx.verdict, missingCtx.failedChecks], ["REVIEW", ["useContext"]]);
  // Re-evaluating a held item: retry with the same operationId once evidence is established.
  const ledger = createCaptureLedger();
  const held = decideCapture({ ...base, receipt: rec }, "USD", "receipt-only", { operationId: "op-h", nowMs: 1101, maxAgeMs: 100, ledger });
  assert.equal(held.verdict, "REVIEW");
  const fresh = { ...rec, evidenceId: "ev-2", issuedAtMs: 1100 };
  assert.equal(decideCapture({ ...base, receipt: fresh }, "USD", "receipt-only", { operationId: "op-h", nowMs: 1101, maxAgeMs: 100, ledger }).use, "first-use");
  assert.equal(decideCapture({ ...base, receipt: fresh }, "USD", "receipt-only", { operationId: "op-h", nowMs: 1150, maxAgeMs: 100, ledger }).use, "retry");
});

test("revocation at or before the evaluation time blocks", () => {
  const base = { expectedAmountMinor: "200", expectedTransactionId: "cap-A" };
  const rec = { transactionId: "cap-A", amountMinor: "200", currency: "USD", evidenceId: "ev-r", issuedAtMs: 1000 };
  const ctx = () => ({ operationId: "op-r", nowMs: 1050, maxAgeMs: 100, ledger: createCaptureLedger() });
  for (const revokedAtMs of [999, 1000, 1050]) {
    const d = decideCapture({ ...base, receipt: { ...rec, revokedAtMs } }, "USD", "receipt-only", ctx());
    assert.deepEqual([d.verdict, d.mayContinue, d.failedChecks], ["BLOCK", false, ["revoked"]], String(revokedAtMs));
  }
  assert.equal(decideCapture({ ...base, receipt: { ...rec, revokedAtMs: 1051 } }, "USD", "receipt-only", ctx()).verdict, "PASS");
  assert.equal(decideCapture({ ...base, receipt: { ...rec, revokedAtMs: null } }, "USD", "receipt-only", ctx()).verdict, "PASS");
});

test("payout-destination-change-v1: D1-D5", () => {
  const { approved, changed, cases } = suite.payoutDestination;
  const want = Object.fromEntries(cases.map(c => [c.id, c]));
  const base = { expectedAmountMinor: "1000", expectedTransactionId: "txn-pay-1" };
  const rec = (evidenceId, destinationRef) => ({ amountMinor: "1000", transactionId: "txn-pay-1", currency: "USD",
    evidenceId, issuedAtMs: nowMs - 1000, payee: "supplier-acme", destinationRef });
  const run = (input, operationId, ledger = createCaptureLedger()) =>
    decideCapture(input, "USD", "receipt-or-payment", { operationId, nowMs, maxAgeMs, ledger });
  const check = (id, d) => {
    assert.equal(d.verdict, want[id].verdict, id);
    if (want[id].failedChecks) assert.deepEqual(d.failedChecks, want[id].failedChecks, id);
  };
  const ledger = createCaptureLedger();
  check("D1", run({ ...base, expectedDestinationRef: approved, receipt: rec("ev-1", approved) }, "op-pay-1", ledger));
  check("D2", run({ ...base, expectedDestinationRef: approved, receipt: rec("ev-2", changed) }, "op-pay-2"));
  check("D3", run({ ...base, expectedDestinationRef: changed, receipt: rec("ev-3", changed) }, "op-pay-3"));
  check("D4", run({ ...base, expectedDestinationRef: null, receipt: rec("ev-4", changed) }, "op-pay-4"));
  check("D4-unbound", run({ ...base, receipt: rec("ev-4b", changed) }, "op-pay-4b"));
  check("D5", run({ ...base, expectedDestinationRef: changed, receipt: rec("ev-5", changed) }, "op-pay-1", ledger));
  assert.equal(run({ ...base, expectedDestinationRef: changed, receipt: rec("ev-5", changed) }, "op-pay-5", ledger).use, "first-use");
  // Evidence that omits the destination while one is bound holds.
  const { destinationRef, ...bare } = rec("ev-6", approved);
  void destinationRef;
  assert.equal(run({ ...base, expectedDestinationRef: approved, receipt: bare }, "op-pay-6").verdict, "REVIEW");
});
