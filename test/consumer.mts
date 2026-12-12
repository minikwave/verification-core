import { decideCapture, type CaptureInput, type CapturePolicy } from "@minikwave/verification-core";
import { openSqliteCaptureLedger, type WorkState } from "@minikwave/verification-core/sqlite";

const policy: CapturePolicy = "receipt-only";
const capture: CaptureInput = { expectedAmountMinor: "5", expectedTransactionId: "t",
  receipt: { amountMinor: "5", currency: "USD", transactionId: "t", evidenceId: "r", issuedAtMs: 10 } };
const ledger = openSqliteCaptureLedger("consumer.sqlite");
try {
  const check = (operationId: string) =>
    decideCapture(capture, "USD", policy, { ledger, operationId, nowMs: 12, maxAgeMs: 2 });
  if (check("a").use !== "first-use" || check("a").use !== "retry" ||
      !check("b").failedChecks.includes("duplicateEvidence")) throw Error("consumer mismatch");
  console.log("TYPES PASS ESM, SQLite, first-use, retry, duplicate");
} finally {
  ledger.close();
}

// @ts-expect-error unsupported policy must fail type checking
const invalid: CapturePolicy = "fallback";
// @ts-expect-error processing requires a mode and phase
const incomplete: WorkState = { status: "processing" };
