import { createHash, randomBytes } from "node:crypto";

export function forbidden() {
  const error = new Error("Operator permission denied");
  error.code = "ERR_REVIEW_FORBIDDEN";
  throw error;
}

const digest = value => createHash("sha256").update(value).digest("hex");

// Called under BEGIN IMMEDIATE when approving or reserving a send. The
// session IDs are non-secret references, never bearer credentials.
export function sessionApprovals(db, isSessionActive, now) {
  if (isSessionActive !== undefined && typeof isSessionActive !== "function") forbidden();
  if (isSessionActive) {
    db.exec(`CREATE TABLE IF NOT EXISTS capture_approvals (
      preview_seq INTEGER PRIMARY KEY REFERENCES capture_reviews(seq),
      token_hash TEXT NOT NULL UNIQUE, approver_id TEXT NOT NULL,
      approver_session TEXT NOT NULL, expires_ms INTEGER NOT NULL,
      issued_ms INTEGER NOT NULL, consumed_ms INTEGER
    )`);
  }

  function active(operatorId, role, sessionId) {
    if (!isSessionActive || typeof sessionId !== "string" || !sessionId.trim() ||
        isSessionActive({ operatorId, role, sessionId }) !== true) forbidden();
  }

  function requireSession(actor) {
    if (isSessionActive) return active(actor.operatorId, actor.role, actor.sessionId);
    // Once enabled, never let another connection silently downgrade this file.
    if (actor.sessionId !== undefined ||
        db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'capture_approvals'").get()) forbidden();
  }

  function preview(id, attempt, reference, actor) {
    const latest = db.prepare(`
      SELECT r.seq, r.operator_id, r.session_id, r.reference, r.verified_role, r.decision, r.reviewed_ms
      FROM capture_reviews r JOIN capture_work w USING(operation_id)
      WHERE r.operation_id = ? AND r.attempt = ? AND w.attempt = r.attempt
        AND w.status = 'processing' AND w.mode = 'external' AND w.idempotent = 1
      ORDER BY r.seq DESC LIMIT 1
    `).get(id, attempt);
    if (latest?.decision !== "not-processed" || latest.verified_role !== "reviewer" ||
        latest.reference !== reference || latest.operator_id === actor.operatorId ||
        now() < latest.reviewed_ms || now() >= latest.reviewed_ms + 300000) forbidden();
    active(latest.operator_id, "reviewer", latest.session_id);
    return latest;
  }

  function issue(id, attempt, reference, actor) {
    if (!isSessionActive) forbidden();
    const row = preview(id, attempt, reference, actor);
    const approvalId = randomBytes(32).toString("base64url");
    const issued = now();
    const expiresAtMs = Math.min(issued + 120000, row.reviewed_ms + 300000);
    const update = db.prepare(`
      INSERT INTO capture_approvals(preview_seq, token_hash, approver_id, approver_session, expires_ms, issued_ms)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(preview_seq) DO UPDATE SET token_hash = excluded.token_hash,
        approver_id = excluded.approver_id, approver_session = excluded.approver_session,
        expires_ms = excluded.expires_ms, issued_ms = excluded.issued_ms
      WHERE consumed_ms IS NULL
    `).run(row.seq, digest(approvalId), actor.operatorId, actor.sessionId, expiresAtMs, issued);
    if (update.changes !== 1) forbidden();
    return { approvalId, expiresAtMs };
  }

  function verify(id, attempt, reference, actor, approvalId, consume = false) {
    if (!isSessionActive) {
      if (approvalId !== undefined) forbidden();
      return;
    }
    if (typeof approvalId !== "string" || !/^[a-zA-Z0-9_-]{43}$/.test(approvalId)) forbidden();
    const row = preview(id, attempt, reference, actor);
    const grant = db.prepare(`
      SELECT * FROM capture_approvals WHERE preview_seq = ? AND token_hash = ? AND consumed_ms IS NULL
    `).get(row.seq, digest(approvalId));
    if (!grant || grant.approver_id !== actor.operatorId || grant.approver_session !== actor.sessionId) forbidden();
    const recheck = () => {
      if (now() < grant.issued_ms || now() >= grant.expires_ms) forbidden();
      active(row.operator_id, "reviewer", row.session_id);
      active(grant.approver_id, "approver", grant.approver_session);
    };
    recheck();
    if (consume) {
      const update = db.prepare(`
        UPDATE capture_approvals SET consumed_ms = ? WHERE preview_seq = ? AND consumed_ms IS NULL
      `).run(now(), row.seq);
      if (update.changes !== 1) forbidden();
    }
    return recheck;
  }

  return { requireSession, issue, verify };
}
