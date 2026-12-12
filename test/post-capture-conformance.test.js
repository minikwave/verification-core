import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decideCapture } from "@minikwave/verification-core";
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
