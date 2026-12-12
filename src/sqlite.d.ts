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
export type ExternalReply = (WorkOutcome & { operationId: string }) | null;
export interface ExternalWork {
  execute(operationId: string): ExternalReply | Promise<ExternalReply>;
  lookup(operationId: string): ExternalReply | Promise<ExternalReply>;
}

export interface SqliteCaptureLedger extends CaptureLedger {
  getOperation(operationId: string): WorkState | { status: "untracked" } | null;
  pendingOperations(): string[];
  runLocal(operationId: string, handler: (tx: LocalTransaction) => JsonValue): WorkOutcome;
  runExternal(operationId: string, work: ExternalWork): Promise<WorkState>;
  close(): void;
}

/** One file per trusted scope. Set workMode before the first admission to track work. */
export declare function openSqliteCaptureLedger(
  filename: string,
  options?: { busyTimeoutMs?: number; workMode?: WorkMode },
): SqliteCaptureLedger;
