import { bindingHash, createReviewStore } from "./sqlite-review.js";
import { constants as sql } from "node:sqlite";

export function validateId(id) {
  if (typeof id !== "string" || !id.trim() || id.includes("\0") || !id.isWellFormed()) {
    throw new TypeError("Invalid capture ID");
  }
}

function requireChange({ changes }) {
  if (changes !== 1) throw new Error("Work transition was not persisted");
}

// Keep transaction control and ledger bookkeeping out of application statements.
// Handlers and the database schema must still be trusted.
function authorize(action, table, _column, schema) {
  if (action === sql.SQLITE_SELECT || action === sql.SQLITE_FUNCTION) return sql.SQLITE_OK;
  if (![sql.SQLITE_INSERT, sql.SQLITE_UPDATE, sql.SQLITE_DELETE, sql.SQLITE_READ].includes(action)
      || schema !== "main" || /^(capture_|sqlite_)/i.test(table)) return sql.SQLITE_DENY;
  return sql.SQLITE_OK;
}

function localResult(db, handler) {
  let active = true;
  const run = (statement, ...parameters) => {
    if (!active || !db.isTransaction) throw new Error("Local work has ended");
    return db.prepare(statement).run(...parameters).changes;
  };
  db.exec("SAVEPOINT local_work");
  db.setAuthorizer(authorize);
  let result;
  try {
    result = handler({ run });
    if (typeof result?.then === "function") {
      Promise.resolve(result).catch(() => {});
      throw new TypeError("Local work must be synchronous");
    }
  } catch (error) {
    // Leave storage faults to the outer transaction. An application failure
    // rolls back just the business writes while we still own the writer lock.
    if (error?.code?.startsWith?.("ERR_SQLITE")) throw error;
    result = undefined;
  } finally {
    active = false;
    db.setAuthorizer(null);
  }
  if (!db.isTransaction) throw new Error("Local transaction was rolled back");
  if (result === undefined) {
    db.exec("ROLLBACK TO local_work");
    return { status: "failed", code: "workFailed" };
  }
  return { status: "completed", result };
}

export function createWorkStore(db, mode, transaction, options) {
  if (mode === "local" && typeof db.setAuthorizer !== "function") {
    throw new Error("Local work requires node:sqlite with setAuthorizer");
  }
  transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS capture_work (
      operation_id TEXT PRIMARY KEY REFERENCES capture_operations(operation_id),
      mode TEXT NOT NULL CHECK(mode IN ('local','external')),
      status TEXT NOT NULL CHECK(status IN ('processing','completed','failed')),
      dispatched INTEGER NOT NULL DEFAULT 0 CHECK(dispatched IN (0,1)),
      outcome TEXT,
      CHECK(mode = 'external' OR dispatched = 0),
      CHECK((status = 'processing') = (outcome IS NULL))
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS capture_work_pending
      ON capture_work(mode, operation_id) WHERE status = 'processing';
  `));

  const read = db.prepare(`
    SELECT mode, status, dispatched, outcome FROM capture_operations
    LEFT JOIN capture_work USING(operation_id) WHERE operation_id = ?
  `);
  function snapshot(row) {
    if (!row) return null;
    if (!row.status) return { status: "untracked" };
    if (row.status === "processing") {
      return { status: row.status, mode: row.mode, phase: row.dispatched ? "dispatched" : "ready" };
    }
    return row.status === "failed"
      ? { status: row.status, code: row.outcome }
      : { status: row.status, result: JSON.parse(row.outcome) };
  }

  function getOperation(id) {
    validateId(id);
    return snapshot(read.get(id));
  }

  function requireWork(id, expected) {
    validateId(id);
    const row = read.get(id);
    if (mode !== expected || row?.mode !== expected) {
      throw new Error("No matching tracked operation");
    }
    return snapshot(row);
  }

  // Only terminal transitions are writable. A late reply cannot replace
  // an outcome already reconciled by another worker.
  const finish = db.prepare(`
    UPDATE capture_work SET status = ?, outcome = ?
    WHERE operation_id = ? AND status = 'processing'
  `);
  function settle(id, outcome) {
    let value;
    if (outcome.status === "completed") {
      value = JSON.stringify(outcome.result);
      if (value === undefined) throw new TypeError("A JSON result is required");
    } else if (outcome.status === "failed" && typeof outcome.code === "string" && outcome.code.trim()) {
      value = outcome.code;
    } else {
      throw new TypeError("Expected a final outcome");
    }
    requireChange(finish.run(outcome.status, value, id));
    return getOperation(id);
  }

  const review = createReviewStore(db, mode, transaction, getOperation, settle, options);

  return {
    bindLegacy(id, binding) {
      // Called only after full request fingerprint equality on a verified retry.
      if (mode === "external" && binding) {
        db.prepare(`
          UPDATE capture_work SET binding_sha256 = ?
          WHERE operation_id = ? AND mode = 'external' AND status = 'processing' AND binding_sha256 IS NULL
        `).run(bindingHash(id, binding), id);
      }
    },
    register(id, binding) {
      // Opt in at admission. Old claims may already have produced effects.
      if (mode) {
        const insert = db.prepare(`
          INSERT INTO capture_work(operation_id, mode, status, since_ms, binding_sha256)
          VALUES (?, ?, 'processing', ?, ?)
        `);
        requireChange(insert.run(id, mode, review.now(), bindingHash(id, binding)));
      }
    },
    api: {
      ...review.api,
      getOperation,
      pendingOperations() {
        if (!mode) throw new Error("A workMode is required");
        return db.prepare(`
          SELECT operation_id FROM capture_work
          WHERE status = 'processing' AND mode = ? ORDER BY operation_id
        `).all(mode).map(row => row.operation_id);
      },
      runLocal(id, handler) {
        if (typeof handler !== "function") throw new TypeError("A local handler is required");
        return transaction(() => {
          const state = requireWork(id, "local");
          if (state.status !== "processing") return state;
          return settle(id, localResult(db, handler));
        });
      },
      async runExternal(id, { execute, lookup, idempotency }) {
        if (typeof execute !== "function" || typeof lookup !== "function") {
          throw new TypeError("Both execute and lookup are required");
        }
        const { state, dispatch } = transaction(() => {
          const state = requireWork(id, "external");
          if (state.phase === "ready") {
            if (idempotency === "operationId" && !review.read(id).binding_sha256) {
              throw new Error("Idempotent dispatch requires a verified capture binding");
            }
            const mark = db.prepare(`
              UPDATE capture_work SET dispatched = 1, since_ms = ?, attempt = 1, idempotent = ?
              WHERE operation_id = ?
            `);
            requireChange(mark.run(review.now(), idempotency === "operationId" ? 1 : 0, id));
          }
          return { state, dispatch: review.read(id) };
        });
        if (state.status !== "processing") return state;
        // Never hold a SQLite lock across I/O. Even a timeout or crash just
        // before sending the request leaves all subsequent callers lookup-only.
        const reply = await (state.phase === "ready" ? execute(id) : lookup(id));
        if (reply == null) return getOperation(id);
        if (reply.operationId !== id) throw new Error("External operation ID mismatch");
        return transaction(() => {
          const current = requireWork(id, "external");
          if (current.status !== "processing" || review.read(id).attempt !== dispatch.attempt) return current;
          if (dispatch.idempotent && (!dispatch.binding_sha256 || bindingHash(id, reply) !== dispatch.binding_sha256)) {
            throw new Error("External capture binding mismatch");
          }
          return settle(id, reply);
        });
      },
    },
  };
}
