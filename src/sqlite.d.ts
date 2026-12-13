import type { AdjustmentOrder, AdjustmentLedger, CapturePolicy } from "./index.js";
import type { CaptureLedger } from "./index.js";

export type WorkMode = "local" | "external";
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type WorkOutcome =
  | { status: "completed"; result: JsonValue }
  | { status: "failed"; code: string };
export type WorkState = WorkOutcome
  | { status: "processing"; mode: WorkMode; phase: "ready" | "dispatched" };

export interface LocalTransaction {
  run(statement: string, ...parameters: (string | number | bigint | null | Uint8Array)[]): number | bigint;
}
export type ExternalReply = (WorkOutcome & { operationId: string } & Partial<ExternalBinding>) | null;
export interface ExternalBinding {
  transactionId: string;
  currency: string;
  amountMinor: string;
}
export interface ExternalWork {
  /** Declare only if the provider deduplicates the original and all future sends by operation ID. */
  idempotency?: "operationId";
  execute(operationId: string): ExternalReply | Promise<ExternalReply>;
  lookup(operationId: string): ExternalReply | Promise<ExternalReply>;
}

export interface OverdueOperation {
  operationId: string;
  mode: WorkMode;
  phase: "ready" | "dispatched";
  ageMs: number | null;
  attempt: number;
  bound: boolean;
  idempotent: boolean;
}
export type ProviderRecord = ExternalBinding & { operationId: string; reference: string } &
  (WorkOutcome | { status: "pending" } | { status: "not-processed"; attempt: number });
export interface ReviewOperator {
  /** Non-secret session ID, distinct from the bearer token. */
  sessionId?: string;
  operatorId: string;
  role: "reviewer" | "approver";
}
export interface ReviewRequest {
  credential: string;
  attempt: number;
  lookup(id: string, attempt: number): ProviderRecord | null | Promise<ProviderRecord | null>;
  redeliver?: {
    reference: string;
    approvalId?: string;
    executeOnce(id: string, attempt: number, authorizeSend: () => void): void | Promise<void>;
  };
}
export type ReviewDecision = "completed" | "failed" | "unknown" | "pending" | "not-processed"
  | "mismatch" | "manual-review" | "review-required" | "lookup-error" | "superseded";
export interface ReviewEntry {
  attempt: number;
  reviewedAtMs: number;
  role: ReviewOperator["role"] | null;
  operatorId: string;
  decision: ReviewDecision | "redeliver" | "send-error";
  reference: string | null;
}
export interface SqliteCaptureLedger extends CaptureLedger {
  getOperation(operationId: string): WorkState | { status: "untracked" } | null;
  pendingOperations(): string[];
  overdueOperations(credential: string): OverdueOperation[];
  reviewHistory(operationId: string, credential: string): ReviewEntry[];
  approveExternal(operationId: string, review: {
    credential: string; attempt: number; reference: string;
  }): { approvalId: string; expiresAtMs: number };
  reconcileExternal(operationId: string, review: ReviewRequest): Promise<{
    decision: ReviewDecision; reference: string | null; state: WorkState;
  }>;
  runLocal(operationId: string, handler: (tx: LocalTransaction) => JsonValue): WorkOutcome;
  runExternal(operationId: string, work: ExternalWork): Promise<WorkState>;
  close(): void;
}

/** One file per trusted scope. Set workMode before the first admission to track work. */
export declare function openSqliteCaptureLedger(
  filename: string,
  options?: {
    busyTimeoutMs?: number;
    workMode?: WorkMode;
    reviewAfterMs?: number;
    clock?: () => number;
    /** Required for operator access. A missing or unknown identity is denied. */
    isSessionActive?: (actor: ReviewOperator & { sessionId: string }) => boolean;
    resolveOperator?: (credential: string) => ReviewOperator | null | undefined;
  },
): SqliteCaptureLedger;

/** Keep the initial order and policy fixed when reopening this file. */
export declare function openSqliteAdjustmentLedger(filename: string, order: AdjustmentOrder, policy?: CapturePolicy): AdjustmentLedger & { close(): void };
