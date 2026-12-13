export type Execution = {status: string; output?: unknown};
export type Verdict = boolean | null | undefined;
export type Check = {id: string; required?: boolean; validate(context: {output: unknown; evidence?: Record<string, unknown>}): Verdict};
export type Profile = {id: string; version: string; checks: Check[]};
export type VerificationResult = {status: "PASS" | "BLOCK" | "REVIEW"; mayContinue: boolean; profileId: string | null; profileVersion: string | null; checks: {id: string; required: boolean; status: "PASS" | "FAIL" | "UNKNOWN"; reason: string}[]};
export declare function verifyOutcome(input?: {execution?: Execution; profile?: Profile; evidence?: Record<string, unknown>}): VerificationResult;
export declare function evidenceCheck(id: string, key: string, validate: (value: unknown)=>Verdict): Check;
export declare function exactAmountCheck(id: string, key: string, expected: {amountMinor: string; currency: string}): Check;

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
  binding?: { transactionId: string; amountMinor: string; currency: string };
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
/** Pass the expected currency from trusted configuration. The default policy is receipt-or-payment. */
export declare function decideCapture(input: CaptureInput, currency: string, policy?: CapturePolicy, context?: CaptureUseContext): CaptureDecision;
/** Synchronous, process-local ledger. Reuse the same instance across attempts. */
export declare function createCaptureLedger(): CaptureLedger;

export interface AdjustmentOrder {
  orderId: string;
  transactionId: string | null;
  currency: string;
  paidMinor: string;
}
export interface AdjustmentIdentity {
  action: "refund" | "cancel";
  adjustmentId: string;
}
export interface AdjustmentRecord extends AdjustmentIdentity, Omit<AdjustmentOrder, "paidMinor"> {
  evidenceId: string;
  amountMinor?: string | null;
}
export interface AdjustmentRequest extends AdjustmentIdentity {
  operationId: string;
  amountMinor: string;
  receipt?: AdjustmentRecord | null;
  payment?: AdjustmentRecord | null;
}
export interface AdjustmentObservation extends Omit<AdjustmentRequest, "receipt" | "payment">, Omit<AdjustmentOrder, "paidMinor"> {
  status: "succeeded";
}
export interface AdjustmentDecision {
  readonly code: "reserved" | "partial" | "refunded" | "cancelled" | "pending" | "retry"
    | "receipt" | "identity" | "binding" | "amount" | "evidenceId" | "retryConflict" | "noReservation"
    | "unconfirmed" | "duplicateEvidence" | "duplicateAdjustment" | "closed" | "useRefund" | "unpaid" | "overBalance";
  readonly status: "paid" | "pending" | "partial" | "refunded" | "cancelled";
  readonly dispatch: boolean;
  readonly remainingMinor: string;
}
export interface AdjustmentLedger {
  reserve(request: AdjustmentRequest): AdjustmentDecision;
  confirm(request: AdjustmentRequest, verifiedObservation: AdjustmentObservation): AdjustmentDecision;
}
/** Process-local. Defaults to receipt-only. Do not use for cross-process dispatch. */
export declare function createAdjustmentLedger(order: AdjustmentOrder, policy?: CapturePolicy): AdjustmentLedger;
