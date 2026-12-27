// Offline unit tests for the verification-core-backed pre-verdict (no validator needed).
// Named *.check.ts so the repo-root `node --test` runner does not pick it up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCaptureLedger } from "@minikwave/verification-core";
import { preVerdict, type Receipt } from "./prejudge.ts";

const payee = "MerchantPubkey1111111111111111111111111111111";
const r: Receipt = { hash: "5ec0de01", amount: 1_000_000n, payee, expiresAt: 2000 };

test("happy path passes once", () => {
  const L = createCaptureLedger();
  assert.equal(preVerdict(r, { label: "a", hash: r.hash, amount: r.amount, payee }, 1000, L), "PASS");
});
test("second operation on same receipt is blocked as used", () => {
  const L = createCaptureLedger();
  preVerdict(r, { label: "a", hash: r.hash, amount: r.amount, payee }, 1000, L);
  assert.equal(preVerdict(r, { label: "b", hash: r.hash, amount: r.amount, payee }, 1000, L), "BLOCK(RECEIPT_USED)");
});
test("amount +1 minor unit is blocked", () => {
  assert.equal(preVerdict(r, { label: "a", hash: r.hash, amount: r.amount + 1n, payee }, 1000, createCaptureLedger()), "BLOCK(AMOUNT_MISMATCH)");
});
test("expired is blocked (now >= expires_at)", () => {
  assert.equal(preVerdict(r, { label: "a", hash: r.hash, amount: r.amount, payee }, 2000, createCaptureLedger()), "BLOCK(RECEIPT_EXPIRED)");
});
test("payee mismatch is blocked", () => {
  assert.equal(preVerdict(r, { label: "a", hash: r.hash, amount: r.amount, payee: "Attacker111" }, 1000, createCaptureLedger()), "BLOCK(PAYEE_MISMATCH)");
});
test("unknown receipt is blocked", () => {
  assert.equal(preVerdict(undefined, { label: "a", hash: "00", amount: 1n, payee }, 1000, createCaptureLedger()), "BLOCK(UNKNOWN_RECEIPT)");
});
