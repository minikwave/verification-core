import { decideCapture, createCaptureLedger } from "@minikwave/verification-core";
import { Ed25519PublicKey, Ed25519Signature, AccountAddress } from "@aptos-labs/ts-sdk";

export type Receipt = { hash: Uint8Array; amount: bigint; payee: string; expiresAt: number };
export type Attempt = { label: string; hash: Uint8Array; amount: bigint; payee: string; signature: Uint8Array };

const hex = (b: Uint8Array) => "0x" + Buffer.from(b).toString("hex");
const u64le = (v: bigint | number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };

/** Same bytes as receipt_gate::receipt_message: DOMAIN || hash || bcs(u64) || bcs(address) || bcs(u64). */
export function receiptMessage(hash: Uint8Array, amount: bigint, payee: string, expiresAt: number): Uint8Array {
  return Buffer.concat([
    Buffer.from("APTOS_RECEIPT_GATE_V1"),
    Buffer.from(hash),
    u64le(amount),
    Buffer.from(AccountAddress.fromString(payee, { maxMissingChars: 63 }).toUint8Array()),
    u64le(expiresAt),
  ]);
}

/**
 * Off-chain pre-verdict using the real verification-core decision contract.
 * Mirrors the Starknet example: the registered receipt is the authenticated
 * "payment" record, the attempt is the "receipt", and the shared ledger enforces
 * single-use (duplicate => BLOCK). Expiry, payee binding and the authority's
 * ed25519 signature are Aptos-specific and are checked around decideCapture,
 * in the same order as the Move module.
 */
export function preVerdict(
  r: Receipt | undefined,
  a: Attempt,
  now: number,
  authorityPubkey: Uint8Array,
  ledger: ReturnType<typeof createCaptureLedger>,
): string {
  if (!r) return "BLOCK(UNKNOWN_RECEIPT)";
  if (now >= r.expiresAt) return "BLOCK(RECEIPT_EXPIRED)";
  const input = {
    expectedTransactionId: hex(r.hash),
    expectedAmountMinor: r.amount.toString(),
    receipt: {
      transactionId: hex(a.hash),
      amountMinor: a.amount.toString(),
      currency: "USD",
      evidenceId: `attempt:${hex(a.hash)}`,
      issuedAtMs: 1000,
    },
    payment: {
      transactionId: hex(r.hash),
      amountMinor: r.amount.toString(),
      currency: "USD",
      evidenceId: `aptos:${hex(r.hash)}`,
      issuedAtMs: 1000,
    },
  };
  // Dry run first (no ledger) so a refused attempt never consumes the receipt.
  const opts = { operationId: `op:${a.label}`, nowMs: 1050, maxAgeMs: 1_000_000 };
  const dry = decideCapture(input, "USD", "receipt-or-payment", opts);
  if (dry.failedChecks.includes("amount")) return "BLOCK(AMOUNT_MISMATCH)";
  if (!AccountAddress.fromString(r.payee, { maxMissingChars: 63 }).equals(AccountAddress.fromString(a.payee, { maxMissingChars: 63 }))) return "BLOCK(PAYEE_MISMATCH)";
  const sigOk = a.signature.length === 64 && new Ed25519PublicKey(authorityPubkey).verifySignature({
    message: receiptMessage(r.hash, r.amount, r.payee, r.expiresAt),
    signature: new Ed25519Signature(a.signature),
  });
  if (!sigOk) return "BLOCK(BAD_SIGNATURE)";
  const d = decideCapture(input, "USD", "receipt-or-payment", { ...opts, ledger });
  if (d.mayContinue && d.use === "first-use") return "PASS";
  if (d.failedChecks.includes("duplicateEvidence")) return "BLOCK(RECEIPT_USED)";
  return `BLOCK(${d.failedChecks[0] ?? "REVIEW"})`;
}
