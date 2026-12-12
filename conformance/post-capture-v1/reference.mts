/** Authenticated inputs for one successful fixed-price capture. */
export interface CaptureEvidence {
  amountMinor?: string | null;
  transactionId?: string | null;
  currency?: string | null;
}

export interface CaptureInput {
  expectedAmountMinor: string;
  /** Supply the trusted ID to require complete transaction and currency fields. */
  expectedTransactionId?: string;
  receipt?: CaptureEvidence & { capturedAmountMinor?: string | null };
  payment?: CaptureEvidence;
}

export interface CaptureDecision {
  mayContinue: boolean;
  failedChecks: ("amount" | "currency" | "receipt" | "transactionId")[];
}

export type CapturePolicy = "receipt-or-payment" | "receipt-only";

export function verifyCapture(input: CaptureInput, policy: CapturePolicy = "receipt-or-payment", currency = "USD"): CaptureDecision {
  if (policy !== "receipt-or-payment" && policy !== "receipt-only") {
    throw new RangeError("Expected receipt-or-payment or receipt-only");
  }
  let amount = input.receipt?.amountMinor ?? input.receipt?.capturedAmountMinor;
  if (amount == null && policy === "receipt-or-payment") {
    amount = input.payment?.amountMinor;
  }
  const failedChecks: CaptureDecision["failedChecks"] = [];
  const expected = input.expectedAmountMinor;
  if (typeof expected !== "string" || !/^(0|[1-9]\d*)$/.test(expected) || amount !== expected) {
    failedChecks.push("amount");
  }
  if (!input.receipt || typeof input.receipt !== "object" || Array.isArray(input.receipt)) {
    failedChecks.push("receipt");
  }

  const transaction = input.expectedTransactionId;
  let requireBinding = Object.hasOwn(input, "expectedTransactionId");
  let matchesId = typeof transaction === "string" && transaction.trim().length > 0;
  let matchesCurrency = typeof currency === "string" && /^[A-Z]{3,12}$/.test(currency);
  for (const record of [input.receipt, input.payment]) {
    if (record == null) continue;
    const hasId = Object.hasOwn(record, "transactionId");
    const hasCurrency = Object.hasOwn(record, "currency");
    if (hasId || hasCurrency) requireBinding = true;
    if (!hasId || record.transactionId !== transaction) matchesId = false;
    if (!hasCurrency || record.currency !== currency) matchesCurrency = false;
  }
  if (requireBinding && !matchesId) failedChecks.push("transactionId");
  if (requireBinding && !matchesCurrency) failedChecks.push("currency");
  return { mayContinue: failedChecks.length === 0, failedChecks: failedChecks.sort() };
}
