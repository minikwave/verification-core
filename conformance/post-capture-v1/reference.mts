/** Normalized evidence for one fixed-price capture, all amounts in one currency. */
export interface CaptureInput {
  expectedAmountMinor: string;
  receipt?: { amountMinor?: string | null; capturedAmountMinor?: string | null };
  payment?: { amountMinor?: string | null };
}

export interface CaptureDecision {
  mayContinue: boolean;
  failedChecks: ("amount" | "receipt")[];
}

export function verifyCapture(input: CaptureInput): CaptureDecision {
  const amount = input.receipt?.amountMinor
    ?? input.receipt?.capturedAmountMinor
    ?? input.payment?.amountMinor;
  const failedChecks: CaptureDecision["failedChecks"] = [];
  const expected = input.expectedAmountMinor;
  if (typeof expected !== "string" || !/^(0|[1-9]\d*)$/.test(expected) || amount !== expected) {
    failedChecks.push("amount");
  }
  if (!input.receipt || typeof input.receipt !== "object" || Array.isArray(input.receipt)) {
    failedChecks.push("receipt");
  }
  return { mayContinue: failedChecks.length === 0, failedChecks };
}
