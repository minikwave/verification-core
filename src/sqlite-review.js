import { createHash } from "node:crypto";

function validText(value) {
  return typeof value === "string" && value.trim() && value.isWellFormed() && !value.includes("\0");
}

export function bindingHash(id, binding) {
  if (!binding || !validText(binding.transactionId) || !validText(binding.currency)
      || !validText(binding.amountMinor)) return null;
  const fields = [id, binding.transactionId, binding.currency, binding.amountMinor];
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

export function createReviewStore(db, mode, transaction, getOperation, settle, {
  clock = Date.now, reviewAfterMs = 900000, resolveOperator,
}) {
  if (typeof clock !== "function" || !Number.isSafeInteger(reviewAfterMs) || reviewAfterMs <= 0) {
    throw new TypeError("Expected a clock function and a positive reviewAfterMs");
  }
  function now() {
    const time = clock();
    if (!Number.isSafeInteger(time) || time < 0) throw new RangeError("Invalid ledger clock");
    return time;
  }

  transaction(() => {
    // Existing rows have no reliable start time. Surface them immediately.
    if (!db.prepare("PRAGMA table_info(capture_work)").all().some(c => c.name === "since_ms")) {
      db.exec(`
        ALTER TABLE capture_work ADD COLUMN since_ms INTEGER;
        ALTER TABLE capture_work ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE capture_work ADD COLUMN binding_sha256 TEXT;
        ALTER TABLE capture_work ADD COLUMN idempotent INTEGER NOT NULL DEFAULT 0;
        UPDATE capture_work SET attempt = 1 WHERE dispatched = 1;
      `);
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS capture_work_age ON capture_work(mode, since_ms, operation_id)
        WHERE status = 'processing';
      CREATE TABLE IF NOT EXISTS capture_reviews (
        seq INTEGER PRIMARY KEY,
        operation_id TEXT NOT NULL REFERENCES capture_work(operation_id),
        attempt INTEGER NOT NULL,
        reviewed_ms INTEGER NOT NULL,
        operator_id TEXT NOT NULL,
        decision TEXT NOT NULL,
        reference TEXT,
        verified_role TEXT
      );
      CREATE INDEX IF NOT EXISTS capture_review_history ON capture_reviews(operation_id, seq);
      CREATE UNIQUE INDEX IF NOT EXISTS capture_review_once ON capture_reviews(operation_id, reference)
        WHERE decision = 'redeliver';
    `);
    // Pre-authorization reviews remain visible but cannot authorize a send.
    if (!db.prepare("PRAGMA table_info(capture_reviews)").all().some(c => c.name === "verified_role")) {
      db.exec("ALTER TABLE capture_reviews ADD COLUMN verified_role TEXT");
    }
  });

  const current = db.prepare("SELECT * FROM capture_work WHERE operation_id = ?");
  const log = db.prepare(`
    INSERT INTO capture_reviews(operation_id, attempt, reviewed_ms, operator_id, decision, reference, verified_role)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  // Only the trusted host resolves identities. Never trust operator names
  // or roles supplied by the client. A resolver must run synchronously.
  function requireRole(credential, role, previousId) {
    let actor;
    if (validText(credential) && typeof resolveOperator === "function") {
      actor = resolveOperator(credential);
    }
    if (!validText(actor?.operatorId) || actor.role !== role ||
        (previousId !== undefined && actor.operatorId !== previousId)) {
      const error = new Error("Operator permission denied");
      error.code = "ERR_REVIEW_FORBIDDEN";
      throw error;
    }
    return actor.operatorId;
  }

  function overdueOperations(credential) {
    requireRole(credential, "reviewer");
    if (!mode) throw new Error("A workMode is required");
    const time = now();
    return db.prepare(`
      SELECT operation_id, dispatched, since_ms, attempt, idempotent, binding_sha256
      FROM capture_work WHERE mode = ? AND status = 'processing'
        AND (since_ms IS NULL OR since_ms <= ?)
      ORDER BY since_ms, operation_id
    `).all(mode, time - reviewAfterMs).map(row => ({
      operationId: row.operation_id, mode, phase: row.dispatched ? "dispatched" : "ready",
      ageMs: row.since_ms === null ? null : time - row.since_ms,
      attempt: row.attempt, bound: !!row.binding_sha256, idempotent: !!row.idempotent,
    }));
  }

  function reviewHistory(id, credential) {
    requireRole(credential, "reviewer");
    return db.prepare(`
      SELECT attempt, reviewed_ms AS reviewedAtMs, operator_id AS operatorId, verified_role AS role, decision, reference
      FROM capture_reviews WHERE operation_id = ? ORDER BY seq
    `).all(id).map(row => ({ ...row }));
  }

  // Operator input selects a job and an attempt. Only the application's
  // authenticated adapter supplies evidence. No I/O runs under the writer lock.
  async function reconcileExternal(id, { credential, attempt, lookup, redeliver }) {
    const role = redeliver === undefined ? "reviewer" : "approver";
    const operatorId = requireRole(credential, role);
    if (mode !== "external" || !validText(id)
        || !Number.isSafeInteger(attempt) || attempt < 1 || typeof lookup !== "function"
        || (redeliver !== undefined && (!validText(redeliver?.reference)
          || typeof redeliver.executeOnce !== "function"))) {
      throw new TypeError("Expected an external operation, operator, attempt and provider adapter");
    }
    const reference = redeliver?.reference;
    const executeOnce = redeliver?.executeOnce;
    function eligible(row, expected) {
      return row?.mode === "external" && row.dispatched && row.status === "processing"
        && row.attempt === expected && row.binding_sha256;
    }
    const initial = current.get(id);
    if (!eligible(initial, attempt) || initial.since_ms !== null && initial.since_ms > now() - reviewAfterMs) {
      throw new Error("Expected an overdue, bound external dispatch at the selected attempt");
    }

    async function inspect(expected, allowSend) {
      let reply, lookupFailed = false;
      try {
        reply = await lookup(id, expected);
      } catch {
        lookupFailed = true;
      }
      return transaction(() => {
        // A grant can be revoked while waiting for the provider. Recheck
        // before persisting a decision or reserving any new delivery.
        requireRole(credential, role, operatorId);
        const row = current.get(id);
        const ref = validText(reply?.reference) ? reply.reference : null;
        const record = decision => {
          if (log.run(id, expected, now(), operatorId, decision, ref, role).changes !== 1) {
            throw new Error("Review was not persisted");
          }
          return { decision, reference: ref, state: getOperation(id) };
        };
        if (!eligible(row, expected)) return record("superseded");
        if (lookupFailed) return record("lookup-error");
        if (reply == null) return record("unknown");
        if (!ref || reply.operationId !== id || bindingHash(id, reply) !== row.binding_sha256) {
          return record("mismatch");
        }
        if (reply.status === "completed" || reply.status === "failed") {
          settle(id, reply);
          return record(reply.status);
        }
        if (reply.status === "pending") return record("pending");
        if (reply.status !== "not-processed" || reply.attempt !== expected) return record("mismatch");
        if (!row.idempotent) return record("manual-review");
        if (!allowSend) return record(role === "reviewer" ? "not-processed" : "review-required");

        // Require a prior preview and a fresh confirmation of exactly the
        // same provider record. Reserve a new attempt before any network send.
        const preview = db.prepare(`
          SELECT decision, reference, operator_id, verified_role FROM capture_reviews WHERE operation_id = ?
            AND attempt = ? ORDER BY seq DESC LIMIT 1
        `).get(id, expected);
        const used = db.prepare(`
          SELECT 1 FROM capture_reviews WHERE operation_id = ? AND reference = ? AND decision = 'redeliver'
        `).get(id, ref);
        if (used || reference !== ref || preview?.decision !== "not-processed" ||
            preview.reference !== ref || preview.verified_role !== "reviewer" || preview.operator_id === operatorId) {
          return record("review-required");
        }
        const update = db.prepare(`
          UPDATE capture_work SET attempt = attempt + 1, since_ms = ?
          WHERE operation_id = ? AND attempt = ? AND status = 'processing'
        `).run(now(), id, expected);
        if (update.changes !== 1) throw new Error("Recovery was not reserved");
        return record("redeliver");
      });
    }

    const check = await inspect(attempt, !!executeOnce);
    if (check.decision !== "redeliver") return check;
    // Even a timeout might mean the provider committed. Only settle from
    // a fresh independent lookup, never from the send callback's return value.
    requireRole(credential, "approver", operatorId);
    try {
      await executeOnce(id, attempt + 1);
    } catch {
      transaction(() => {
        log.run(id, attempt + 1, now(), operatorId, "send-error", reference, role);
      });
    }
    return inspect(attempt + 1, false);
  }

  return {
    now,
    read: id => current.get(id),
    api: { overdueOperations, reviewHistory, reconcileExternal },
  };
}
