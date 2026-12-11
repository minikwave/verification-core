import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { evidenceCheck, exactAmountCheck, verifyOutcome } from "@minikwave/verification-core";

// The caller has already bound the evidence to one operation and currency.
export function decideCapture(input, currency) {
  const amountMinor = input.receipt?.amountMinor
    ?? input.receipt?.capturedAmountMinor
    ?? input.payment?.amountMinor;
  const decision = verifyOutcome({
    execution: { status: "succeeded", output: { ok: true } },
    profile: { id: "post-capture", version: "1", checks: [
      evidenceCheck("receipt", "receipt", receipt => receipt != null && typeof receipt === "object" && !Array.isArray(receipt)),
      exactAmountCheck("amount", "captured", { amountMinor: input.expectedAmountMinor, currency }),
    ] },
    evidence: { receipt: input.receipt, captured: { amountMinor, currency } },
  });
  const failedChecks = decision.checks.filter(check => check.status !== "PASS").map(check => check.id).sort();
  return { mayContinue: decision.mayContinue, failedChecks };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = JSON.parse(readFileSync(0, "utf8"));
  console.log(JSON.stringify(decideCapture(input, "USD")));
}
