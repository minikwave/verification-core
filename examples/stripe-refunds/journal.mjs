import { DatabaseSync } from "node:sqlite";
import { openSqliteAdjustmentLedger } from "@minikwave/verification-core/sqlite";

// All IDs are chosen by the trusted synthetic checkout, never by the caller.
export function request(order, label, amount) {
  const action = "refund", operationId = order.orderId + "-" + label;
  const adjustmentId = "adj-" + operationId, amountMinor = String(amount);
  const { orderId, transactionId, currency } = order;
  return { action, operationId, adjustmentId, amountMinor,
    receipt: { action, adjustmentId, amountMinor, orderId, transactionId, currency,
      evidenceId: "evidence-" + operationId } };
}

export function metadata(order, input) {
  return { order: order.orderId, operation: input.operationId, adjustment: input.adjustmentId,
    evidence: input.receipt.evidenceId };
}

function matches(order, input, refund) {
  return refund?.object === "refund" && /^re_[a-zA-Z0-9]+$/.test(refund.id) &&
    refund.status === "succeeded" && refund.charge === order.charge &&
    refund.payment_intent === order.transactionId && refund.currency === order.currency.toLowerCase() &&
    Number.isSafeInteger(refund.amount) && refund.amount > 0 && String(refund.amount) === input.amountMinor &&
    Object.entries(metadata(order, input)).every(([k, v]) => refund.metadata?.[k] === v);
}

// Require a complete, one-to-one match including previously posted partials.
// An empty result, a pending refund or an unexpected third-party row blocks the order.
export function reconcile(order, jobs, { charge, refunds }) {
  const paid = Number(order.paidMinor);
  if (charge?.object !== "charge" || charge.id !== order.charge || charge.livemode !== false ||
      charge.paid !== true || charge.captured !== true || charge.status !== "succeeded" ||
      charge.payment_intent !== order.transactionId || charge.metadata?.order !== order.orderId ||
      charge.currency !== order.currency.toLowerCase() || !Number.isSafeInteger(paid) ||
      charge.amount !== paid || charge.amount_captured !== paid ||
      !Array.isArray(refunds) || refunds.length !== jobs.length ||
      new Set(refunds.map(r => r?.id)).size !== refunds.length) return null;
  let total = 0;
  const byOp = new Map();
  for (const job of jobs) {
    const rows = refunds.filter(r => matches(order, job.input, r));
    if (rows.length !== 1 || (job.refundId && job.refundId !== rows[0].id)) return null;
    byOp.set(job.input.operationId, rows[0].id);
    total += rows[0].amount;
  }
  if (byOp.size !== jobs.length || new Set(byOp.values()).size !== jobs.length ||
      total > paid || charge.amount_refunded !== total || charge.refunded !== (paid === total)) return null;
  return byOp;
}

export function journal(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout=10000;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS jobs(
      operation TEXT PRIMARY KEY, adjustment TEXT UNIQUE NOT NULL, order_id TEXT NOT NULL,
      payload TEXT NOT NULL, refund_id TEXT UNIQUE
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_open ON jobs(order_id) WHERE refund_id IS NULL;
    CREATE TABLE IF NOT EXISTS postings(
      operation TEXT PRIMARY KEY, refund_id TEXT UNIQUE NOT NULL, amount INTEGER NOT NULL CHECK(amount>0)
    ) STRICT;
  `);
  function jobs(orderId) {
    return db.prepare("SELECT payload, refund_id FROM jobs WHERE order_id=? ORDER BY rowid")
      .all(orderId).map(row => ({ ...JSON.parse(row.payload), refundId: row.refund_id }));
  }
  // This is the local business effect. No remote side effects inside this transaction.
  function post(input, refundId) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const count = db.prepare("UPDATE jobs SET refund_id=? WHERE operation=? AND refund_id IS NULL")
        .run(refundId, input.operationId).changes;
      if (count) {
        db.prepare("INSERT INTO postings VALUES(?,?,?)")
          .run(input.operationId, refundId, Number(input.amountMinor));
      } else if (!db.prepare("SELECT 1 FROM postings WHERE operation=? AND refund_id=? AND amount=?")
        .get(input.operationId, refundId, Number(input.amountMinor))) throw Error("Posting conflict");
      db.exec("COMMIT");
      return count;
    } catch (e) {
      if (db.isTransaction !== false) {
        try { db.exec("ROLLBACK"); }
        catch { try { db.close(); } catch {} }
      }
      throw e;
    }
  }
  return {
    enqueue(order, input) {
      db.prepare("INSERT INTO jobs(operation,adjustment,order_id,payload) VALUES(?,?,?,?)")
        .run(input.operationId, input.adjustmentId, order.orderId, JSON.stringify({ order, input }));
    },
    jobs, post,
    pending: () => db.prepare("SELECT operation FROM jobs WHERE refund_id IS NULL").all().map(x => x.operation),
    postings: () => db.prepare("SELECT * FROM postings ORDER BY rowid").all(),
    close: () => db.close(),
    async process(operation, provider, afterConfirm = () => {}) {
      const row = db.prepare("SELECT payload FROM jobs WHERE operation=?").get(operation);
      if (!row) throw Error("No approved job");
      const { order, input } = JSON.parse(row.payload);
      const ledger = openSqliteAdjustmentLedger(file, order);
      try {
        const reservation = ledger.reserve(input);
        if (reservation.dispatch) {
          // Only the reservation winner may send. Never resend a pending job.
          if (!await provider.send()) return "disconnected";
        } else if (!["pending", "retry"].includes(reservation.code)) return "hold";
        const proof = reconcile(order, jobs(order.orderId), await provider.read());
        const refundId = proof?.get(operation);
        if (!refundId) return "hold";
        const outcome = ledger.confirm(input, { ...input.receipt, operationId: operation, status: "succeeded" });
        if (!["retry", "partial", "refunded"].includes(outcome.code)) return "hold";
        afterConfirm();
        return post(input, refundId) ? "posted" : "retry";
      } finally { ledger.close(); }
    },
  };
}
