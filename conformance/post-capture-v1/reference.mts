/** Authenticated inputs for one successful fixed-price capture. */
export interface CaptureEvidence {
  evidenceId?: string | null;
  issuedAtMs?: number | null;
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

export type CaptureFailure = "amount" | "currency" | "receipt" | "transactionId"
  | "useContext" | "evidenceId" | "issuedAtMs" | "futureEvidence" | "staleEvidence"
  | "duplicateEvidence" | "retryConflict" | "ledger";

export interface CaptureDecision {
  mayContinue: boolean;
  failedChecks: CaptureFailure[];
  /** A retry reuses the saved outcome. Only first-use can start new work. */
  use?: "first-use" | "retry" | "rejected";
}

export interface CaptureClaim {
  operationId: string;
  evidenceIds: string[];
  fingerprint: string;
}

export interface CaptureLedger {
  /** Reserve all IDs atomically or leave the ledger unchanged. */
  claim(request: CaptureClaim): "first-use" | "retry" | "duplicateEvidence" | "retryConflict";
}

export interface CaptureUseContext {
  operationId: string;
  nowMs: number;
  maxAgeMs: number;
  ledger: CaptureLedger;
}

export type CapturePolicy = "receipt-or-payment" | "receipt-only";

export function createCaptureLedger(): CaptureLedger {
  const history: CaptureClaim[] = [];
  return {
    claim(request) {
      for (const prior of history) {
        if (prior.operationId !== request.operationId && prior.evidenceIds.some(id => request.evidenceIds.includes(id))) {
          return "duplicateEvidence";
        }
      }
      const original = history.find(entry => entry.operationId === request.operationId);
      if (original) return original.fingerprint === request.fingerprint ? "retry" : "retryConflict";
      history.push(request);
      return "first-use";
    },
  };
}

export function verifyCapture(
  input: CaptureInput, policy: CapturePolicy = "receipt-or-payment", currency = "USD", context?: CaptureUseContext,
): CaptureDecision {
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
  const records = [input.receipt, input.payment].filter((record): record is CaptureEvidence => record != null);
  const checkUse = context !== undefined || records.some(record =>
    Object.hasOwn(record, "evidenceId") || Object.hasOwn(record, "issuedAtMs"));
  if (checkUse) requireBinding = true;
  if (requireBinding && !matchesId) failedChecks.push("transactionId");
  if (requireBinding && !matchesCurrency) failedChecks.push("currency");
  if (!checkUse) return { mayContinue: failedChecks.length === 0, failedChecks: failedChecks.sort() };

  const errors = new Set(failedChecks);
  const ids = new Set<string>();
  const validTime = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  const validContext = context != null && typeof context.operationId === "string" && context.operationId.trim() !== ""
    && validTime(context.nowMs) && validTime(context.maxAgeMs) && typeof context.ledger?.claim === "function";
  if (!validContext) errors.add("useContext");
  const identity = [];
  for (const record of records) {
    const id = record.evidenceId;
    if (typeof id !== "string" || !id.trim() || ids.has(id)) errors.add("evidenceId");
    else ids.add(id);
    const time = record.issuedAtMs;
    identity.push([id, time]);
    if (!validContext) continue;
    if (!validTime(time)) errors.add("issuedAtMs");
    else if (time > context.nowMs) errors.add("futureEvidence");
    else if (time < context.nowMs - context.maxAgeMs) errors.add("staleEvidence");
  }
  if (validContext && !errors.size) {
    const supplemental = policy === "receipt-only" ? null : input.payment?.amountMinor ?? null;
    const fingerprint = JSON.stringify([
      transaction, currency, expected, policy, identity,
      input.receipt?.amountMinor ?? null, input.receipt?.capturedAmountMinor ?? null, supplemental,
    ]);
    try {
      const use = context.ledger.claim({ operationId: context.operationId, evidenceIds: [...ids], fingerprint });
      if (use === "first-use" || use === "retry") return { mayContinue: true, failedChecks: [], use };
      errors.add(use === "duplicateEvidence" || use === "retryConflict" ? use : "ledger");
    } catch {
      errors.add("ledger");
    }
  }
  return { mayContinue: false, failedChecks: [...errors].sort(), use: "rejected" };
}
