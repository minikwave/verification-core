import { assertRefundLedger, refundGuard } from "./refund-integrity.js";
import { DatabaseSync } from "node:sqlite";
import { initialAdjustment, adjust } from "./adjustments.js";

const id = value => typeof value === "string" && !!value.trim() && value.isWellFormed() && !value.includes("\0");
const same = (a, b, keys) => keys.every(key => a[key] === b[key]);
const orderKeys = ["orderId", "transactionId", "currency"];
const opKeys = ["operationId", "adjustmentId", "amountMinor", "action"];
const terminal = status => ["failed", "canceled"].includes(status);

// One trusted merchant per file. The host authenticates approvals, provider reads
// and operators. This API never sends a payment request or authorizes a replacement.
export function openSqliteRefundWatch(filename, { reviewAfterMs = 86400000, clock = Date.now } = {}) {
  if (!id(filename) || filename === ":memory:" || !Number.isSafeInteger(reviewAfterMs) || reviewAfterMs < 1)
    throw TypeError("Persistent storage and a positive deadline required");
  const db = new DatabaseSync(filename);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  try {
    if (!one("PRAGMA database_list").file) throw Error("Persistent file required");
    db.exec(`
      PRAGMA busy_timeout=10000;
      PRAGMA synchronous=FULL;
      BEGIN IMMEDIATE;
    `);
    assertRefundLedger(db, true);
    db.exec(`
      CREATE TABLE IF NOT EXISTS rw_orders(
        id TEXT PRIMARY KEY, payment TEXT UNIQUE NOT NULL, context TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS rw_jobs(
        op TEXT PRIMARY KEY, adjustment TEXT UNIQUE NOT NULL, evidence TEXT UNIQUE NOT NULL,
        order_id TEXT NOT NULL, payload TEXT NOT NULL, deadline INTEGER NOT NULL,
        status TEXT NOT NULL, refund TEXT UNIQUE, failure TEXT UNIQUE, reason TEXT,
        version INTEGER NOT NULL DEFAULT 0, problem TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS rw_by_order ON rw_jobs(order_id);
      CREATE TABLE IF NOT EXISTS rw_entries(
        op TEXT NOT NULL, kind TEXT NOT NULL, minor TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY(op,kind)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS rw_cases(
        op TEXT PRIMARY KEY, reason TEXT NOT NULL, opened INTEGER NOT NULL, owner TEXT, resolved INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS rw_alternate_settlements(
        op TEXT PRIMARY KEY, payment_ref TEXT UNIQUE NOT NULL, proposal TEXT UNIQUE NOT NULL, at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS rw_history(
        seq INTEGER PRIMARY KEY, op TEXT NOT NULL, at INTEGER NOT NULL, event TEXT NOT NULL
      ) STRICT;
      COMMIT;
    `);
  } catch (e) { db.close(); throw e; }

  const guard = refundGuard(db);
  function atomic(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      guard.verify();
      const now = clock();
      if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(now + reviewAfterMs)) throw Error("Invalid clock");
      const result = fn(now);
      guard.verify();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      guard.invalidate();
      if (db.isTransaction) db.exec("ROLLBACK");
      throw e;
    }
  }
  function history(op, now, event) {
    run("INSERT INTO rw_history(op,at,event) VALUES (?,?,?)", op, now, event);
  }
  function flag(op, now, reason) {
    const previous = one("SELECT reason,resolved FROM rw_cases WHERE op=?", op);
    if (previous && previous.resolved === null && previous.reason === reason) return;
    run(`INSERT INTO rw_cases(op,reason,opened) VALUES(?,?,?)
      ON CONFLICT(op) DO UPDATE SET reason=excluded.reason, resolved=NULL,
      owner=CASE WHEN resolved IS NULL THEN owner ELSE NULL END,
      opened=CASE WHEN resolved IS NULL THEN opened ELSE excluded.opened END`, op, reason, now);
    if (previous && previous.resolved !== null) history(op, now, "reopened");
    history(op, now, "review:" + reason);
  }
  function resolve(op, now) {
    if (run("UPDATE rw_cases SET resolved=? WHERE op=? AND resolved IS NULL", now, op).changes)
      history(op, now, "resolved");
  }
  function submission(order, input, now) {
    const state = initialAdjustment(order, "receipt-only");
    const { operationId: op, adjustmentId, amountMinor, receipt } = input;
    const action = "refund";
    const { orderId, transactionId, currency, paidMinor } = order;
    if (input.action !== action || input.payment != null || ![op, adjustmentId, receipt?.evidenceId,
      orderId, transactionId].every(id) || !adjust(initialAdjustment(order, "receipt-only"), input, "reserve").dispatch)
      throw TypeError("Invalid refund approval");
    const context = JSON.stringify({ orderId, transactionId, currency, paidMinor });
    const payload = JSON.stringify({ operationId: op, adjustmentId, amountMinor, action,
      receipt: { orderId, transactionId, currency, adjustmentId, action,
        evidenceId: receipt.evidenceId, amountMinor } });
    const known = one("SELECT context FROM rw_orders WHERE id=? OR payment=?", orderId, transactionId);
    if (known && known.context !== context) return "conflict";
    const prior = one("SELECT payload FROM rw_jobs WHERE op=? OR adjustment=? OR evidence=?",
      op, adjustmentId, receipt.evidenceId);
    if (prior) return prior.payload === payload ? "retry" : "conflict";
    for (const row of all("SELECT * FROM rw_jobs WHERE order_id=? ORDER BY rowid", orderId)) {
      if (row.status !== "succeeded" || row.problem) return "blocked";
      const past = JSON.parse(row.payload);
      if (!adjust(state, past, "reserve").dispatch ||
          !["partial","refunded"].includes(adjust(state, past, "confirm",
            { ...past.receipt, operationId: row.op, status: "succeeded" }).code)) throw Error("Invalid refund history");
    }
    if (!adjust(state, input, "reserve").dispatch) return "blocked";
    if (!known) run("INSERT INTO rw_orders VALUES(?,?,?)", orderId, transactionId, context);
    run(`INSERT INTO rw_jobs(op,adjustment,evidence,order_id,payload,deadline,status)
      VALUES(?,?,?,?,?,?,'unknown')`, op, adjustmentId, receipt.evidenceId, orderId, payload, now + reviewAfterMs);
    history(op, now, "reserved");
    return "reserved";
  }

  function observe(op, version, proof, now) {
    const job = one("SELECT * FROM rw_jobs WHERE op=?", op);
    if (!job) throw Error("Unknown operation");
    if (version !== job.version) return "stale";
    const input = JSON.parse(job.payload);
    const conflict = reason => {
      run("UPDATE rw_jobs SET problem=?, version=version+1 WHERE op=?", reason, op);
      if (reason !== job.problem) history(op, now, reason);
      if (reason !== "unobserved" || job.deadline <= now || job.status === "succeeded") flag(op, now, reason);
      return "hold";
    };
    if (!proof) return conflict("unobserved");
    const { status, refundId, failureId = null, reason = null } = proof;
    if (!same(input, proof, opKeys) || !same(input.receipt, proof, [...orderKeys, "evidenceId"]) ||
        !id(refundId) || (job.refund && job.refund !== refundId) ||
        !["pending", "requires_action", "succeeded", "failed", "canceled"].includes(status) ||
        (status === "failed" ? !id(failureId) || !id(reason) : failureId !== null || reason !== null) ||
        (terminal(job.status) && (status !== job.status || failureId !== job.failure || reason !== job.reason)) ||
        (job.status === "succeeded" && !["succeeded","failed"].includes(status)) ||
        one("SELECT op FROM rw_jobs WHERE op<>? AND (refund=? OR failure=?)", op, refundId, failureId))
      return conflict("conflict");

    run(`UPDATE rw_jobs SET status=?,refund=?,failure=?,reason=?,problem=NULL,version=version+1
      WHERE op=?`, status, refundId, failureId, reason, op);
    if (status !== job.status) {
      history(op, now, status);
      if (status === "succeeded")
        run("INSERT INTO rw_entries VALUES(?, 'refund', ?, ?)", op, input.amountMinor, now);
      if (status === "failed" && job.status === "succeeded")
        run("INSERT INTO rw_entries VALUES(?, 'reversal', ?, ?)", op, "-" + input.amountMinor, now);
    }
    if (status === "failed" && one("SELECT 1 FROM rw_alternate_settlements WHERE op=?",op))
      resolve(op,now);
    else if (terminal(status) || status === "requires_action") flag(op, now, status);
    else if (status === "succeeded") resolve(op, now);
    else if (job.deadline <= now) flag(op, now, "overdue");
    return status;
  }

  return Object.freeze({
    reserve: (order, input) => atomic(now => submission(order, input, now)),
    observe: (op, version, proof) => atomic(now => observe(op, version, proof, now)),
    // Success remains in the scan set. A later failure needs a compensating entry.
    jobs: () => all(`SELECT context,payload,deadline,status,refund,failure,reason,version,problem
      FROM rw_jobs JOIN rw_orders ON rw_orders.id=rw_jobs.order_id ORDER BY rw_jobs.rowid`)
      .map(({ context, payload, ...row }) => ({ ...row, order: JSON.parse(context), input: JSON.parse(payload) })),
    sweep: () => atomic(now => {
      for (const { op, problem } of all(`SELECT op,problem FROM rw_jobs WHERE deadline<=?
        AND status IN ('unknown','pending')`, now)) flag(op, now, problem || "overdue");
      return all("SELECT * FROM rw_cases WHERE resolved IS NULL ORDER BY opened,op");
    }),
    claim: (op, owner) => atomic(now => {
      if (!id(owner)) throw TypeError("Expected a trusted operator");
      if (!run("UPDATE rw_cases SET owner=? WHERE op=? AND resolved IS NULL AND owner IS NULL", owner, op).changes)
        return false;
      history(op, now, "claimed");
      return true;
    }),
    entries: () => all("SELECT * FROM rw_entries ORDER BY rowid"),
    history: () => all("SELECT * FROM rw_history ORDER BY seq"),
    close: () => db.close(),
  });
}
