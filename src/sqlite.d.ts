import type { CaptureLedger } from "./index.js";

export interface SqliteCaptureLedger extends CaptureLedger {
  close(): void;
}

/** One file per trusted scope. Requires the built-in node:sqlite module. */
export declare function openSqliteCaptureLedger(
  filename: string,
  options?: { busyTimeoutMs?: number },
): SqliteCaptureLedger;
