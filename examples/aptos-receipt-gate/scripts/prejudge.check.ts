// Offline tests for the verification-core-backed pre-verdict (no local testnet needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Ed25519PrivateKey } from "@aptos-labs/ts-sdk";
import { createCaptureLedger } from "@minikwave/verification-core";
import { preVerdict, receiptMessage, type Receipt } from "./prejudge.ts";

const key = Ed25519PrivateKey.generate(); // throwaway, in-memory only
const other = Ed25519PrivateKey.generate();
const pk = key.publicKey().toUint8Array();
const payee = "0xb0b";
const hash = createHash("sha256").update("receipt-1").digest();
const r: Receipt = { hash, amount: 1_000_000n, payee, expiresAt: 2000 };
const sig = key.sign(receiptMessage(hash, r.amount, payee, r.expiresAt)).toUint8Array();
const at = (o: Partial<{ amount: bigint; payee: string; signature: Uint8Array; label: string }> = {}) =>
  ({ label: o.label ?? "a", hash, amount: o.amount ?? r.amount, payee: o.payee ?? payee, signature: o.signature ?? sig });

test("happy path passes once", () => {
  assert.equal(preVerdict(r, at(), 1000, pk, createCaptureLedger()), "PASS");
});
test("second operation on same receipt is blocked as used", () => {
  const L = createCaptureLedger();
  preVerdict(r, at(), 1000, pk, L);
  assert.equal(preVerdict(r, at({ label: "b" }), 1000, pk, L), "BLOCK(RECEIPT_USED)");
});
test("refused attempt does not consume the receipt", () => {
  const L = createCaptureLedger();
  assert.equal(preVerdict(r, at({ amount: r.amount + 1n }), 1000, pk, L), "BLOCK(AMOUNT_MISMATCH)");
  assert.equal(preVerdict(r, at({ label: "b" }), 1000, pk, L), "PASS");
});
test("amount +1 minor unit is blocked", () => {
  assert.equal(preVerdict(r, at({ amount: r.amount + 1n }), 1000, pk, createCaptureLedger()), "BLOCK(AMOUNT_MISMATCH)");
});
test("expired is blocked", () => {
  assert.equal(preVerdict(r, at(), 2000, pk, createCaptureLedger()), "BLOCK(RECEIPT_EXPIRED)");
});
test("payee mismatch is blocked", () => {
  assert.equal(preVerdict(r, at({ payee: "0xee1" }), 1000, pk, createCaptureLedger()), "BLOCK(PAYEE_MISMATCH)");
});
test("signature by another key is blocked", () => {
  const forged = other.sign(receiptMessage(hash, r.amount, payee, r.expiresAt)).toUint8Array();
  assert.equal(preVerdict(r, at({ signature: forged }), 1000, pk, createCaptureLedger()), "BLOCK(BAD_SIGNATURE)");
});
test("unknown receipt is blocked", () => {
  assert.equal(preVerdict(undefined, at(), 1000, pk, createCaptureLedger()), "BLOCK(UNKNOWN_RECEIPT)");
});
