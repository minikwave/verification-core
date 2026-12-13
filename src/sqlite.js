import { initialAdjustment, adjust } from "./adjustments.js";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createWorkStore, validateId } from "./sqlite-work.js";

// Acquire the writer lock before inspecting ownership. A second process
// must see the first process's committed decision before it can claim.
function transaction(db, run) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    // SQLite can roll back automatically on I/O errors.
    if (db.isTransaction !== false) db.exec("ROLLBACK");
    throw error;
  }
}

export function openSqliteCaptureLedger(filename, { busyTimeoutMs = 5000, workMode, clock, reviewAfterMs, resolveOperator, isSessionActive } = {}) {
  if (typeof filename !== "string" || !filename.trim() || filename.includes("\0") || filename === ":memory:") {
    throw new TypeError("A persistent SQLite file path is required");
  }
  if (!Number.isInteger(busyTimeoutMs) || busyTimeoutMs < 0 || busyTimeoutMs > 2147483647) {
    throw new RangeError("busyTimeoutMs must be an integer from 0 through 2147483647");
  }

  if (workMode !== undefined && workMode !== "local" && workMode !== "external") {
    throw new TypeError("workMode must be local or external");
  }

  const db = new DatabaseSync(filename);
  try {
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
    db.exec("PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL");
    if (!db.prepare("PRAGMA database_list").get().file) {
      throw new TypeError("A persistent SQLite file is required");
    }
    transaction(db, () => db.exec(`
      CREATE TABLE IF NOT EXISTS capture_operations (
        operation_id TEXT PRIMARY KEY,
        fingerprint_sha256 TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS capture_evidence (
        evidence_id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL REFERENCES capture_operations(operation_id)
      ) WITHOUT ROWID;
    `));

    const work = createWorkStore(db, workMode, run => transaction(db, run), { clock, reviewAfterMs, resolveOperator, isSessionActive });
    const ownedElsewhere = db.prepare(
      "SELECT 1 FROM capture_evidence WHERE evidence_id = ? AND operation_id <> ?"
    );
    const lookup = db.prepare("SELECT fingerprint_sha256 FROM capture_operations WHERE operation_id = ?");
    const reserveOperation = db.prepare(
      "INSERT INTO capture_operations (operation_id, fingerprint_sha256) VALUES (?, ?)"
    );
    const reserveEvidence = db.prepare(
      "INSERT INTO capture_evidence (evidence_id, operation_id) VALUES (?, ?)"
    );

    let closed = false;
    return {
      ...work.api,
      claim({ operationId, evidenceIds, fingerprint, binding }) {
        if (closed) throw new Error("SQLite capture ledger is closed");
        // SQLite text keys must round-trip through the startup recovery scan.
        validateId(operationId);
        for (const id of evidenceIds) validateId(id);
        const digest = createHash("sha256").update(fingerprint).digest("hex");
        return transaction(db, () => {
          if (evidenceIds.some(id => ownedElsewhere.get(id, operationId))) return "duplicateEvidence";
          const previous = lookup.get(operationId);
          if (previous) {
            if (previous.fingerprint_sha256 !== digest) return "retryConflict";
            work.bindLegacy(operationId, binding);
            return "retry";
          }
          reserveOperation.run(operationId, digest);
          for (const id of evidenceIds) reserveEvidence.run(id, operationId);
          work.register(operationId, binding);
          return "first-use";
        });
      },
      close() {
        if (!closed) db.close();
        closed = true;
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

/** One durable decision stream per orderId. Reopen with the original paid total. */
export function openSqliteAdjustmentLedger(filename, order, policy = "receipt-only") {
  if (typeof filename !== "string" || !filename.trim() || filename.includes("\0") || filename === ":memory:") {
    throw new TypeError("A persistent SQLite file path is required");
  }
  const seed = initialAdjustment(order, policy);
  const key = seed.order.orderId;
  const db = new DatabaseSync(filename);
  try {
    db.exec("PRAGMA busy_timeout=10000; PRAGMA synchronous=FULL");
    if (!db.prepare("PRAGMA database_list").get().file) throw new Error("A persistent database is required");
    db.exec("CREATE TABLE IF NOT EXISTS verification_adjustments_v1(order_id TEXT PRIMARY KEY, snapshot TEXT NOT NULL) STRICT");
    const read = db.prepare("SELECT snapshot FROM verification_adjustments_v1 WHERE order_id=?");
    const update = db.prepare("UPDATE verification_adjustments_v1 SET snapshot=? WHERE order_id=?");
    function current() {
      const state = JSON.parse(read.get(key).snapshot);
      if (JSON.stringify(state.order) !== JSON.stringify(seed.order)) {
        throw new Error("Conflicting order context or policy");
      }
      return state;
    }
    transaction(db, () => {
      db.prepare("INSERT OR IGNORE INTO verification_adjustments_v1 VALUES (?, ?)").run(key, JSON.stringify(seed));
      current();
    });
    function apply(input, mode, observation) {
      return transaction(db, () => {
        const state = current();
        const result = adjust(state, input, mode, observation);
        if (result.dispatch || ["partial","refunded","cancelled"].includes(result.code)) {
          if (update.run(JSON.stringify(state), key).changes !== 1) throw new Error("Adjustment not recorded");
        }
        return result;
      });
    }
    return Object.freeze({
      reserve: input => apply(input, "reserve"),
      confirm: (input, observation) => apply(input, "confirm", observation),
      close: () => db.close(),
    });
  } catch (error) {
    db.close();
    throw error;
  }
}

export { openSqliteRefundWatch } from "./refund-watch.js";

export { openSqlitePayoutReview } from "./alternate-payout.js";

export { verifyRefundSnapshot } from "./refund-integrity.js";

export { planRefundRecovery, releaseRefundCopy } from "./refund-recovery.js";
