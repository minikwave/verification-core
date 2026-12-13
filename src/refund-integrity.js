import { DatabaseSync } from "node:sqlite";

const valid = s => typeof s === "string" && !!s.trim() && !s.includes("\0");
const amount = s => typeof s === "string" && /^[1-9][0-9]*$/.test(s);
function reject(reason = "inconsistent evidence") {
  const error = new Error("Refund ledger quarantined: " + reason);
  error.reason = reason;
  error.code = "ERR_REFUND_QUARANTINED";
  throw error;
}
function parse(value) {
  try { return JSON.parse(value); } catch { reject(); }
}

// Called inside a single stable SQLite snapshot. Never repair or mark the file.
// Group by operation before adding to the order: row order cannot create credit.
export function assertRefundLedger(db, allowNew = false) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t=>t.name));
  if (allowNew && ![...tables].some(t=>/^(rw_|ap_)/.test(t))) return;
  for (const name of ["rw_orders","rw_jobs","rw_entries","rw_history","rw_cases"])
    if (!tables.has(name)) reject("incomplete schema");
  const orders = new Map();
  for (const row of db.prepare("SELECT * FROM rw_orders").iterate()) {
    const ctx = parse(row.context);
    if (!valid(row.id) || !valid(row.payment) || ctx?.orderId !== row.id ||
        ctx.transactionId !== row.payment || !/^[A-Z]{3}$/.test(ctx.currency) ||
        !amount(ctx.paidMinor)) reject();
    orders.set(row.id, {ctx, paid:BigInt(ctx.paidMinor), net:0n, pending:0n});
  }
  const jobs = new Map();
  for (const j of db.prepare("SELECT * FROM rw_jobs").iterate()) {
    const o = orders.get(j.order_id), p = parse(j.payload), r = p?.receipt;
    if (!o || ![j.op,j.evidence,j.adjustment].every(valid) ||
        p?.operationId !== j.op || p.adjustmentId !== j.adjustment || p.action !== "refund" ||
        r?.evidenceId !== j.evidence || r.orderId !== j.order_id ||
        r.transactionId !== o.ctx.transactionId || r.currency !== o.ctx.currency ||
        r.action !== p.action || r.adjustmentId !== p.adjustmentId ||
        !amount(p.amountMinor) || r.amountMinor !== p.amountMinor ||
        !["unknown","pending","requires_action","succeeded","failed","canceled"].includes(j.status) ||
        (j.status === "unknown" ? j.refund !== null : !valid(j.refund)) ||
        (j.status === "failed" ? !valid(j.failure) || !valid(j.reason) : j.failure !== null || j.reason !== null))
      reject();
    const value = BigInt(p.amountMinor);
    if (value > o.paid) reject("amount exceeds payment");
    jobs.set(j.op, {o, status:j.status, value, posted:false, reversed:false, paidOut:false});
  }
  for (const {op,kind,minor} of db.prepare("SELECT op,kind,minor FROM rw_entries").iterate()) {
    const job = jobs.get(op);
    if (!job) reject();
    if (kind === "refund" && !job.posted && minor === String(job.value)) job.posted = true;
    else if (kind === "reversal" && !job.reversed && minor === "-" + job.value) job.reversed = true;
    else reject();
  }
  if (tables.has("rw_alternate_settlements")) {
    for (const row of db.prepare("SELECT * FROM rw_alternate_settlements").iterate()) {
      const job = jobs.get(row.op);
      if (!job || job.status !== "failed" || job.paidOut || !valid(row.payment_ref) || !valid(row.proposal)) reject();
      job.paidOut = true;
    }
  }
  for (const {o,status,value,posted,reversed,paidOut} of jobs.values()) {
    if (status === "failed") {
      // Failure before posting has neither entry. A late failure needs both.
      if (posted !== reversed) reject("unmatched reversal");
    } else if (reversed || posted !== (status === "succeeded")) reject();
    if (status === "succeeded" || paidOut) o.net += value;
    if (["unknown","pending","requires_action"].includes(status)) o.pending += value;
  }
  for (const {paid,net,pending} of orders.values()) {
    if (net > paid) reject("refunds exceed payment");
    if (net + pending > paid) reject("reservations exceed payment");
  }
}

// Read-only admission for an offline restore. No schema creation or repair.
export function verifyRefundSnapshot(filename) {
  const db = new DatabaseSync(filename, {readOnly:true});
  try {
    db.exec("BEGIN");
    assertRefundLedger(db);
    return true;
  } finally { db.close(); }
}

// Private connection per watch. Read both counters under BEGIN IMMEDIATE.
// A failed transaction must not keep a successful intermediate validation.
export function refundGuard(db) {
  const external = db.prepare("PRAGMA data_version");
  const local = db.prepare("SELECT total_changes() AS n");
  let previous;
  return {
    verify() {
      if (!db.isTransaction) throw Error("Refund validation needs a transaction");
      const stamp = [external.get().data_version,local.get().n];
      if (previous && stamp.every((value,i)=>value === previous[i])) return false;
      assertRefundLedger(db);
      previous = stamp;
      return true;
    },
    invalidate() { previous = undefined; },
  };
}
