// Negative / adversarial regression tests for the capture decision path.
// Added under the GitHub Secure Open Source Fund security hardening work.
// Every case asserts that an attack or malformed input is BLOCKED, not allowed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideCapture, createCaptureLedger } from "../src/index.js";

const base = {
  expectedTransactionId: "cap-A",
  expectedAmountMinor: "200",
  receipt: { transactionId: "cap-A", amountMinor: "200", currency: "USD",
    evidenceId: "provider:receipt-8", issuedAtMs: 1000 },
};
const ctx = (operationId, nowMs, ledger) => ({ operationId, nowMs, maxAgeMs: 100, ledger });

test("N1 conflicting receipt amount is blocked under both policies", () => {
  const input = { ...base, receipt: { ...base.receipt, amountMinor: "999" } };
  assert.equal(decideCapture(input, "USD", "receipt-only").mayContinue, false);
  assert.equal(decideCapture(input, "USD", "receipt-or-payment").mayContinue, false);
});

test("N2 currency mismatch on payment is blocked", () => {
  const input = { ...base, payment: { transactionId: "cap-A", amountMinor: "200", currency: "EUR" } };
  const d = decideCapture(input, "USD", "receipt-or-payment");
  assert.equal(d.mayContinue, false);
  assert.ok(d.failedChecks.length > 0);
});

test("N3 transaction id mismatch is blocked", () => {
  const input = { ...base, receipt: { ...base.receipt, transactionId: "cap-B" } };
  assert.equal(decideCapture(input, "USD", "receipt-only").mayContinue, false);
});

test("N4 replay of the same receipt by a second operation is rejected", () => {
  const ledger = createCaptureLedger();
  assert.equal(decideCapture(base, "USD", "receipt-only", ctx("order-1", 1050, ledger)).use, "first-use");
  const second = decideCapture(base, "USD", "receipt-only", ctx("order-2", 1060, ledger));
  assert.equal(second.mayContinue, false);
  assert.ok(second.failedChecks.includes("duplicateEvidence"));
});

test("N5 stale evidence past maxAge is blocked", () => {
  const ledger = createCaptureLedger();
  decideCapture(base, "USD", "receipt-only", ctx("order-1", 1050, ledger));
  const stale = decideCapture(base, "USD", "receipt-only", ctx("order-1", 5000, ledger));
  assert.equal(stale.mayContinue, false);
  assert.ok(stale.failedChecks.includes("staleEvidence"));
});

test("N6 unknown policy throws rather than defaulting open", () => {
  assert.throws(() => decideCapture(base, "USD", "allow-everything"), RangeError);
});

test("N7 future-dated evidence is blocked", () => {
  const ledger = createCaptureLedger();
  const d = decideCapture(base, "USD", "receipt-only", ctx("order-1", 500, ledger));
  assert.equal(d.mayContinue, false);
  assert.ok(d.failedChecks.includes("futureEvidence"));
});

test("N8 missing amount everywhere under receipt-only is blocked", () => {
  const input = { expectedTransactionId: "cap-A", expectedAmountMinor: "200",
    receipt: { transactionId: "cap-A", currency: "USD" } };
  assert.equal(decideCapture(input, "USD", "receipt-only").mayContinue, false);
});

test("N9 zero-amount conflict is still a conflict", () => {
  const input = { ...base, receipt: { ...base.receipt, amountMinor: "0" } };
  assert.equal(decideCapture(input, "USD", "receipt-or-payment").mayContinue, false);
});

test("N10 retry keeps mayContinue but never yields first-use twice", () => {
  const ledger = createCaptureLedger();
  const first = decideCapture(base, "USD", "receipt-only", ctx("order-1", 1050, ledger));
  const retry = decideCapture(base, "USD", "receipt-only", ctx("order-1", 1080, ledger));
  assert.equal(first.use, "first-use");
  assert.equal(retry.use, "retry");
});
