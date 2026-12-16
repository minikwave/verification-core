import { decideCapture, type CaptureInput, type CapturePolicy } from "@minikwave/verification-core";
import { openSqliteCaptureLedger, type WorkState } from "@minikwave/verification-core/sqlite";
import { createAdjustmentLedger, type AdjustmentOrder } from "@minikwave/verification-core";
import { openSqliteAdjustmentLedger } from "@minikwave/verification-core/sqlite";
import { openSqliteRefundWatch } from "@minikwave/verification-core/sqlite";
import { openSqlitePayoutReview } from "@minikwave/verification-core/sqlite";
import { checkCase, caseLine } from "@minikwave/verification-core/case";
const syntheticBytes = new TextEncoder().encode(caseLine("bound-fallback"));
if (checkCase(syntheticBytes) !== "bound-fallback") throw Error("case comparison failed");
// Compile the consumer with just the package declarations and TypeScript.
// Use a private directory even when two test runners share a checkout.
const builtin = (name: string) => import(name);
const { mkdtempSync, rmSync } = await builtin("node:fs");
const { tmpdir } = await builtin("node:os");
const { join } = await builtin("node:path");
const dir = mkdtempSync(join(tmpdir(), "vc-consumer-"));
try {
  const policy: CapturePolicy = "receipt-only";
  const capture: CaptureInput = { expectedAmountMinor: "5", expectedTransactionId: "t",
    receipt: { amountMinor: "5", currency: "USD", transactionId: "t", evidenceId: "r", issuedAtMs: 10 } };
  const ledger = openSqliteCaptureLedger(join(dir, "consumer.sqlite"));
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

  const order: AdjustmentOrder = {orderId:"demo", transactionId:"cap", currency:"USD", paidMinor:"100"};
  const local = createAdjustmentLedger(order, "receipt-only");
  const persistent = openSqliteAdjustmentLedger(join(dir, "consumer.sqlite"), order);
  persistent.close();

  const watch = openSqliteRefundWatch(join(dir, "watch.sqlite"), { reviewAfterMs: 60000 });
  watch.sweep();
  watch.close();

  const review = openSqlitePayoutReview(join(dir, "watch.sqlite"), {
    epoch:"fixture", resolveOperator:()=>null, isSessionActive:()=>false,
    verifyFailure:()=>null, claimOnce:()=>"unknown", lookupPayment:()=>null,
  });
  review.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
