import { metadata } from "./journal.mjs";

// One fresh charge per fixture. Reject foreign, duplicated and contradictory
// refunds. Never infer completion from a POST response or an elapsed deadline.
export function observation(job, chargeId, { charge: c, refunds }) {
  const { order: o, input: i } = job;
  const payment = o.transactionId;
  if (!Array.isArray(refunds) || refunds.length !== 1 ||
      c?.object !== "charge" || c.livemode !== false || c.paid !== true || c.captured !== true ||
      c.id !== chargeId || c.status !== "succeeded" || c.payment_intent !== payment ||
      c.currency !== o.currency.toLowerCase() || c.metadata?.order !== o.orderId ||
      c.amount !== Number(o.paidMinor) || c.amount_captured !== c.amount) return null;
  const r = refunds[0];
  if (r?.object !== "refund" || !/^re_[a-zA-Z0-9]+$/.test(r.id) ||
      r.charge !== c.id || r.payment_intent !== payment || r.currency !== c.currency ||
      r.amount !== Number(i.amountMinor) || !Number.isSafeInteger(r.amount) ||
      Object.entries(metadata(o, i)).some(([k,v]) => r.metadata?.[k] !== v)) return null;
  if (r.status === "succeeded" && (c.amount_refunded !== r.amount ||
      c.refunded !== (r.amount === c.amount))) return null;
  if (r.status === "failed" && (!/^txn_[a-zA-Z0-9]+$/.test(r.failure_balance_transaction) ||
      !r.failure_reason || c.amount_refunded !== 0 || c.refunded !== false)) return null;
  return { ...i.receipt, operationId: i.operationId, refundId: r.id, status: r.status,
    failureId: r.failure_balance_transaction ?? null, reason: r.failure_reason ?? null };
}
