import type { CaptureEvidence, CaptureFailure, CaptureInput, CapturePolicy, CaptureUseContext } from "./index.js";
export { createCaptureLedger } from "./index.js";

export interface VerdictEvidence extends CaptureEvidence {
  /** Payout destination the provider reports for this record. */
  destinationRef?: string | null;
  /** Authenticated revocation time; at or before nowMs blocks. */
  revokedAtMs?: number | null;
}

export interface VerdictCaptureInput extends CaptureInput {
  /** Destination bound by the trusted approval. Present but null means the approval did not bind one (REVIEW). */
  expectedDestinationRef?: string | null;
  receipt?: VerdictEvidence & { capturedAmountMinor?: string | null };
  payment?: VerdictEvidence;
}

export interface VerdictCaptureDecision {
  mayContinue: boolean;
  failedChecks: (CaptureFailure | "destination" | "revoked")[];
  use?: "first-use" | "retry" | "rejected";
  /** PASS: continue. BLOCK: evidence contradicts the request. REVIEW: evidence missing or unverifiable; hold and retry with the same operationId. */
  verdict: "PASS" | "BLOCK" | "REVIEW";
  /** The policy clock used (context.nowMs), echoed for recomputation. */
  evaluatedAtMs?: number;
  maxAgeMs?: number;
}

export declare function decideCapture(input: VerdictCaptureInput, currency: string, policy?: CapturePolicy, context?: CaptureUseContext): VerdictCaptureDecision;
