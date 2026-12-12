export type Execution = {status: string; output?: unknown};
export type Verdict = boolean | null | undefined;
export type Check = {id: string; required?: boolean; validate(context: {output: unknown; evidence?: Record<string, unknown>}): Verdict};
export type Profile = {id: string; version: string; checks: Check[]};
export type VerificationResult = {status: "PASS" | "BLOCK" | "REVIEW"; mayContinue: boolean; profileId: string | null; profileVersion: string | null; checks: {id: string; required: boolean; status: "PASS" | "FAIL" | "UNKNOWN"; reason: string}[]};
export declare function verifyOutcome(input?: {execution?: Execution; profile?: Profile; evidence?: Record<string, unknown>}): VerificationResult;
export declare function evidenceCheck(id: string, key: string, validate: (value: unknown)=>Verdict): Check;
export declare function exactAmountCheck(id: string, key: string, expected: {amountMinor: string; currency: string}): Check;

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

export type CapturePolicy = "receipt-or-payment" | "receipt-only";
/** The caller authenticates and binds both records to one capture and currency. Defaults to receipt-or-payment. */
export declare function decideCapture(input: CaptureInput, currency: string, policy?: CapturePolicy): CaptureDecision;
