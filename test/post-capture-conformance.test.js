import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createCaptureLedger, decideCapture } from "@minikwave/verification-core";
import { decideCapture as example } from "../examples/post-capture.mjs";

function fixture(name) {
  const url = new URL(`../conformance/post-capture-v1/${name}`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8"));
}

const suites = [fixture("cases.json"), fixture("binding-cases.json")];
const overrides = fixture("policy-overrides.json");

for (const suite of suites) {
  for (const { id, input, expected } of suite.cases) {
    test(`${suite.profile} default: ${id}`, () => {
      assert.deepEqual(example(input, suite.currency), expected);
    });
    for (const policy of ["receipt-or-payment", "receipt-only"]) {
      test(`${policy}: ${id}`, () => {
        assert.deepEqual(decideCapture(input, suite.currency, policy), overrides[policy][id] ?? expected);
      });
    }
  }
}

test("an invalid policy cannot silently allow a payment fallback", () => {
  const input = { expectedAmountMinor: "0", receipt: {}, payment: { amountMinor: "0" } };
  for (const policy of ["receipt", "", null, false]) {
    assert.throws(() => decideCapture(input, "USD", policy), RangeError);
  }
});

test("receipt-only never reads the supplementary amount or trusts an input policy", () => {
  const input = {
    expectedAmountMinor: "0",
    receipt: {},
    policy: "receipt-or-payment",
    payment: { get amountMinor() { throw new Error("Unexpected payment amount read"); } },
  };
  assert.deepEqual(decideCapture(input, "USD", "receipt-only"), { mayContinue: false, failedChecks: ["amount"] });
});

test("a conflicting zero on the receipt takes precedence over a matching payment", () => {
  const input = { expectedAmountMinor: "200", receipt: { amountMinor: "0" }, payment: { amountMinor: "200" } };
  assert.deepEqual(decideCapture(input, "USD"), { mayContinue: false, failedChecks: ["amount"] });
});

test("expected identity is trusted configuration, including non-USD currencies", () => {
  const input = {
    expectedAmountMinor: "200",
    expectedTransactionId: "cap-A",
    receipt: { amountMinor: "200", transactionId: "cap-A", currency: "KRW" },
  };
  for (const policy of ["receipt-only", "receipt-or-payment"]) {
    assert.deepEqual(decideCapture(input, "KRW", policy), { mayContinue: true, failedChecks: [] });
    assert.deepEqual(decideCapture(input, "USD", policy), { mayContinue: false, failedChecks: ["currency"] });
    assert.deepEqual(decideCapture({ ...input, expectedTransactionId: "" }, "KRW", policy),
      { mayContinue: false, failedChecks: ["transactionId"] });
  }
});

test("a trusted transaction ID requires identity even if the provider omits all metadata", () => {
  const input = { expectedTransactionId: "cap-A", expectedAmountMinor: "200", receipt: { amountMinor: "200" } };
  for (const policy of ["receipt-only", "receipt-or-payment"]) {
    assert.deepEqual(decideCapture(input, "USD", policy), { mayContinue: false, failedChecks: ["currency", "transactionId"] });
  }
});

for (const { id, input, expected } of fixture("reuse-cases.json").cases) {
  for (const policy of ["receipt-or-payment", "receipt-only"]) {
    test(`${policy}: ${id}`, () => {
      const ledger = createCaptureLedger();
      const attempts = input.attempts.map(({ capture, operationId, nowMs, maxAgeMs }) =>
        decideCapture(capture, "USD", policy, { operationId, nowMs, maxAgeMs, ledger }));
      assert.deepEqual({ attempts }, overrides[policy][id] ?? expected);
    });
  }
}

const capture = {
  expectedTransactionId: "cap-1", expectedAmountMinor: "200",
  receipt: { transactionId: "cap-1", currency: "USD", amountMinor: "200", evidenceId: "r1", issuedAtMs: 1000 },
};

test("reuse metadata requires a complete trusted context", () => {
  assert.deepEqual(decideCapture(capture, "USD"), { mayContinue: false, failedChecks: ["useContext"], use: "rejected" });
  const ledger = createCaptureLedger();
  const context = { operationId: "order", nowMs: 1000, maxAgeMs: 100, ledger };
  for (const invalid of [{ nowMs: NaN }, { maxAgeMs: 0.5 }, { operationId: " " }, { ledger: null }]) {
    const decision = decideCapture(capture, "USD", "receipt-only", { ...context, ...invalid });
    assert.deepEqual(decision.failedChecks, ["useContext"]);
  }
  assert.equal(decideCapture(capture, "USD", "receipt-only", context).use, "first-use");
});

test("ledger failures and unknown claim results never allow continuation", () => {
  for (const claim of [() => { throw new Error("unavailable"); }, () => undefined, () => true]) {
    const context = { operationId: "order", nowMs: 1000, maxAgeMs: 100, ledger: { claim } };
    const decision = decideCapture(capture, "USD", "receipt-only", context);
    assert.deepEqual(decision, { mayContinue: false, failedChecks: ["ledger"], use: "rejected" });
  }
});

test("retries recheck the policy, amount, currency and time before reusing an outcome", () => {
  const context = { operationId: "order", nowMs: 1000, maxAgeMs: 100, ledger: createCaptureLedger() };
  const check = (input, policy = "receipt-only") => decideCapture(input, "USD", policy, context);
  assert.equal(check(capture).use, "first-use");
  assert.deepEqual(check(capture, "receipt-or-payment").failedChecks, ["retryConflict"]);
  assert.deepEqual(check({ ...capture, receipt: { ...capture.receipt, currency: "KRW" } }).failedChecks, ["currency"]);
  assert.deepEqual(check({ ...capture, expectedAmountMinor: "201" }).failedChecks, ["amount"]);
  assert.equal(check(capture).use, "retry");
  context.nowMs = 1101;
  assert.deepEqual(check(capture).failedChecks, ["staleEvidence"]);
});

test("the same operation cannot switch amount sources on retry", () => {
  const context = { operationId: "order", nowMs: 1000, maxAgeMs: 100, ledger: createCaptureLedger() };
  const payment = { ...capture.receipt, evidenceId: "p1" };
  const input = { ...capture, payment };
  assert.equal(decideCapture(input, "USD", "receipt-or-payment", context).use, "first-use");
  const revised = { ...input, receipt: { ...input.receipt, amountMinor: null } };
  assert.deepEqual(decideCapture(revised, "USD", "receipt-or-payment", context).failedChecks, ["retryConflict"]);
});
