import type { AdjustmentOrder, AdjustmentRequest, AdjustmentLedger, CapturePolicy } from "./index.js";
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

export type RefundObservation = {
  operationId: string; adjustmentId: string; evidenceId: string; action: "refund";
  orderId: string; transactionId: string; currency: string; amountMinor: string; refundId: string;
  status: "pending" | "requires_action" | "succeeded" | "failed" | "canceled";
  failureId?: string | null; reason?: string | null;
};
export interface RefundJob {
  order: AdjustmentOrder; input: AdjustmentRequest; deadline: number; version: number;
  status: RefundObservation["status"] | "unknown"; refund: string | null;
  failure: string | null; reason: string | null; problem: string | null;
}
export interface RefundCase {
  op: string; reason: string; owner: string | null; opened: number; resolved: null;
}
/** Use only with authenticated, complete provider observations and trusted approvals. */
export declare function openSqliteRefundWatch(filename: string,
  options?: { reviewAfterMs?: number; clock?: () => number }): {
  reserve(order: AdjustmentOrder, input: AdjustmentRequest): "reserved" | "retry" | "conflict" | "blocked";
  observe(op: string, version: number, proof: RefundObservation | null): RefundObservation["status"] | "stale" | "hold";
  jobs(): RefundJob[];
  sweep(): RefundCase[];
  claim(op: string, owner: string): boolean;
  entries(): { op: string; kind: "refund" | "reversal"; minor: string; at: number }[];
  history(): { seq: number; op: string; event: string; at: number }[];
  close(): void;
};

export type AlternatePayoutIntent = Readonly<{
  key: string; operationId: string; adjustmentId: string; orderId: string; transactionId: string;
  refundId: string; failureId: string; currency: string; amountMinor: string;
  evidenceId: string; destinationRef: string; evidenceRef: string;
}>;
export type PayoutAuthority = {
  epoch: string;
  clock?: () => number;
  resolveOperator: (credential: string) => (ReviewOperator & {sessionId:string}) | null | undefined;
  isSessionActive: (user: ReviewOperator & {sessionId:string}) => boolean;
  verifyFailure: (intent: AlternatePayoutIntent) => (AlternatePayoutIntent & {
    status:"failed"; eligible:boolean; verifiedAt:number
  }) | null;
  claimOnce: (intent: AlternatePayoutIntent) => "first" | "existing" | "unknown";
  lookupPayment: (key:string) => (AlternatePayoutIntent & {
    paymentRef:string; status:string; verifiedAt:number
  }) | null;
};
export declare function openSqlitePayoutReview(filename:string, authority:PayoutAuthority): {
  propose(op:string, credential:string, destinationRef:string, evidenceRef:string):string;
  review(proposal:string, credential:string):AlternatePayoutIntent;
  decide(proposal:string, credential:string, decision:"approve"|"reject"):"approved"|"rejected";
  reserve(proposal:string, credential:string):{
    code:"reserved"|"reconcile"|"replay"; instruction:AlternatePayoutIntent|null
  };
  confirm(proposal:string, credential:string):"hold"|"confirmed";
  history(op:string, credential:string):Array<{
    seq:number; proposal:string; actor:string; event:string; reason:string; at:number; intent:AlternatePayoutIntent
  }>;
  close():void;
};

/** Throws ERR_REFUND_QUARANTINED on inconsistent refund evidence. */
export declare function verifyRefundSnapshot(filename: string): true;

export type RecoveryStatement = {
  merchant:string; reference:string; complete:true; observedAt:number; transactionId:string;
  currency:string; orderId:string; paidMinor:string; netMinor:string;
  refunds:ReadonlyArray<{
    operationId:string; adjustmentId:string; evidenceId:string; refundId:string;
    transactionId:string; currency:string; amountMinor:string;
  } & ({status:"succeeded"} | {status:"failed"; failureId:string; reason:string; failedAt:number})>;
};
export type RefundReader = {
  merchant:string; epoch:string; clock?:()=>number; readVerifiedStatement():RecoveryStatement;
};
export type RecoveryAuthority = RefundReader & {
  liveApproval(role:"reviewer"|"approver", digest:string): {
    role:"reviewer"|"approver"; digest:string; approved:boolean; active:boolean;
    at:number; actor:string; session:string;
  } | null;
  claimOnce(record:Readonly<{key:string;binding:string;digest:string;copy:string;reviewer:string;approver:string}>):
    "first"|"resume"|"blocked";
};
export declare function planRefundRecovery(file:string, host:RefundReader):Readonly<{
  merchant:string; epoch:string; source:string; reference:string; orderId:string; transactionId:string;
  currency:string; paidMinor:string; priorMinor:string; netMinor:string; op:string; refundId:string;
  amount:string; failureId:string; reason:string; failedAt:number; evidence:string; digest:string;
}>;
export declare function releaseRefundCopy(file:string, destination:string, digest:string, host:RecoveryAuthority):
  {digest:string; copy:string; key:string; netMinor:string};
