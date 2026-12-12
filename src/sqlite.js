import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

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

export function openSqliteCaptureLedger(filename, { busyTimeoutMs = 5000 } = {}) {
  if (typeof filename !== "string" || !filename.trim() || filename.includes("\0") || filename === ":memory:") {
    throw new TypeError("A persistent SQLite file path is required");
  }
  if (!Number.isInteger(busyTimeoutMs) || busyTimeoutMs < 0 || busyTimeoutMs > 2147483647) {
    throw new RangeError("busyTimeoutMs must be an integer from 0 through 2147483647");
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
      claim({ operationId, evidenceIds, fingerprint }) {
        if (closed) throw new Error("SQLite capture ledger is closed");
        const digest = createHash("sha256").update(fingerprint).digest("hex");
        return transaction(db, () => {
          if (evidenceIds.some(id => ownedElsewhere.get(id, operationId))) return "duplicateEvidence";
          const previous = lookup.get(operationId);
          if (previous) return previous.fingerprint_sha256 === digest ? "retry" : "retryConflict";
          reserveOperation.run(operationId, digest);
          for (const id of evidenceIds) reserveEvidence.run(id, operationId);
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
