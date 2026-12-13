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

import { createAdjustmentLedger, type AdjustmentOrder } from "@minikwave/verification-core";
import { openSqliteAdjustmentLedger } from "@minikwave/verification-core/sqlite";
const order: AdjustmentOrder = {orderId:"demo", transactionId:"cap", currency:"USD", paidMinor:"100"};
const local = createAdjustmentLedger(order, "receipt-only");
const persistent = openSqliteAdjustmentLedger("consumer.sqlite", order);
persistent.close();

import { openSqliteRefundWatch } from "@minikwave/verification-core/sqlite";
const watch = openSqliteRefundWatch("watch.sqlite", { reviewAfterMs: 60000 });
watch.sweep();
watch.close();

import { openSqlitePayoutReview } from "@minikwave/verification-core/sqlite";
const review = openSqlitePayoutReview("watch.sqlite", {
  epoch:"fixture", resolveOperator:()=>null, isSessionActive:()=>false,
  verifyFailure:()=>null, claimOnce:()=>"unknown", lookupPayment:()=>null,
});
review.close();
