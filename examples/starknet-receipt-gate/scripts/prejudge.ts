import { decideCapture, createCaptureLedger } from "@minikwave/verification-core";

export type Receipt = { hash: string; amount: bigint; payee: string; expiresAt: number };
export type Attempt = { label: string; hash: string; amount: bigint; payee: string };

/**
 * Off-chain pre-verdict using the real verification-core decision contract.
 * We map a Starknet receipt attempt onto decideCapture: the registered receipt
 * is the authenticated "payment" record, the attempt is the "receipt", and the
 * shared ledger enforces single-use (duplicate => BLOCK). Expiry is checked
 * against the on-chain clock before calling, since verification-core keys its
 * own freshness window on evidence timestamps, not the chain's expires_at.
 */
export function preVerdict(
  r: Receipt | undefined,
  a: Attempt,
  now: number,
  ledger: ReturnType<typeof createCaptureLedger>,
): string {
  if (!r) return "BLOCK(UNKNOWN_RECEIPT)";
  if (now >= r.expiresAt) return "BLOCK(RECEIPT_EXPIRED)";
  const input = {
    expectedTransactionId: r.hash,
    expectedAmountMinor: r.amount.toString(),
    receipt: {
      transactionId: a.hash,
      amountMinor: a.amount.toString(),
      currency: "USDC",
      evidenceId: `attempt:${a.hash}`,
      issuedAtMs: 1000,
    },
    payment: {
      transactionId: r.hash,
      amountMinor: r.amount.toString(),
      currency: "USDC",
      evidenceId: `starknet:${r.hash}`,
      issuedAtMs: 1000,
    },
  };
  // payee binding is Starknet-specific, so check it before the amount/identity contract.
  if (BigInt(r.payee) !== BigInt(a.payee)) return "BLOCK(PAYEE_MISMATCH)";
  const d = decideCapture(input, "USDC", "receipt-or-payment", {
    operationId: `op:${a.label}`,
    nowMs: 1050,
    maxAgeMs: 1_000_000,
    ledger,
  });
  if (d.mayContinue && d.use === "first-use") return "PASS";
  if (d.failedChecks.includes("duplicateEvidence")) return "BLOCK(RECEIPT_USED)";
  if (d.failedChecks.includes("amount")) return "BLOCK(AMOUNT_MISMATCH)";
  return `BLOCK(${d.failedChecks[0] ?? "REVIEW"})`;
}

