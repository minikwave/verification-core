// Decisions are scoped to one trusted order. No payment or network I/O.
const id = value => typeof value === "string" && !!value.trim();
const money = value => typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const equal = (a, b, fields) => fields.every(k => Object.hasOwn(a, k) && a[k] === b[k]);
const binding = ["orderId", "transactionId", "currency"];
const action = ["action", "adjustmentId"];

export function initialAdjustment(order, policy) {
  const { orderId, transactionId, currency, paidMinor } = order;
  if (!id(orderId) || typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency) ||
      !money(paidMinor) || (paidMinor === "0" ? transactionId !== null : !id(transactionId)) ||
      !["receipt-only", "receipt-or-payment"].includes(policy)) {
    throw new TypeError("Invalid trusted adjustment context");
  }
  return {
    order: { orderId, transactionId, currency, paidMinor, policy },
    status: paidMinor === "0" ? "pending" : "paid", remainingMinor: paidMinor,
    pending: null, completed: [],
  };
}

function prepare(order, input) {
  if (!record(input)) return "identity";
  const { operationId, adjustmentId, action: kind, amountMinor, receipt, payment } = input;
  if (!id(operationId) || !id(adjustmentId) || !["refund", "cancel"].includes(kind)) return "identity";
  if (!record(receipt)) return "receipt";
  const docs = payment == null ? [receipt] : [receipt, payment];
  if (docs.some(d => !record(d) || !equal(d, order, binding) || !equal(d, input, action))) return "binding";
  const ids = docs.map(d => d.evidenceId);
  if (!ids.every(id) || new Set(ids).size !== ids.length) return "evidenceId";
  const selected = receipt.amountMinor ?? (order.policy === "receipt-or-payment" ? payment?.amountMinor : null);
  if (!money(amountMinor) || (kind === "cancel") !== (amountMinor === "0") ||
      selected !== amountMinor || docs.some(d => d.amountMinor != null && d.amountMinor !== amountMinor)) return "amount";
  // Keep only the immutable operation fields, never an arbitrary receipt body.
  const signature = JSON.stringify([kind, adjustmentId, amountMinor, ids, docs.map(d => d.amountMinor ?? null)]);
  return { operationId, adjustmentId, action: kind, amountMinor, ids, signature };
}

export function adjust(state, input, mode, observation) {
  const result = code => Object.freeze({ code, dispatch: code === "reserved",
    status: state.status, remainingMinor: state.remainingMinor });
  const r = prepare(state.order, input);
  if (typeof r === "string") return result(r);
  const prior = state.completed.find(c => c.operationId === r.operationId);
  if (prior) return result(prior.signature === r.signature ? "retry" : "retryConflict");
  if (mode === "confirm") {
    if (!state.pending || state.pending.operationId !== r.operationId ||
        state.pending.signature !== r.signature) return result("noReservation");
    if (!record(observation) || observation.status !== "succeeded" ||
        !equal(observation, state.order, binding) ||
        !equal(observation, r, [...action, "operationId", "amountMinor"])) return result("unconfirmed");
    state.remainingMinor = String(BigInt(state.remainingMinor) - BigInt(r.amountMinor));
    state.status = r.action === "cancel" ? "cancelled" : state.remainingMinor === "0" ? "refunded" : "partial";
    state.completed.push(state.pending);
    state.pending = null;
    return result(state.status);
  }
  if (state.pending) return result("pending");
  if (state.completed.some(c => c.adjustmentId === r.adjustmentId)) return result("duplicateAdjustment");
  if (state.completed.some(c => c.ids.some(v => r.ids.includes(v)))) return result("duplicateEvidence");
  if (state.status === "refunded" || state.status === "cancelled") return result("closed");
  if (r.action === "cancel" && state.status !== "pending") return result("useRefund");
  if (r.action === "refund" && state.status === "pending") return result("unpaid");
  if (BigInt(r.amountMinor) > BigInt(state.remainingMinor)) return result("overBalance");
  state.pending = r;
  return result("reserved");
}

/** Synchronous and process-local. Only dispatch when reserve returns dispatch: true. */
export function createAdjustmentLedger(order, policy = "receipt-only") {
  const state = initialAdjustment(order, policy);
  return Object.freeze({
    reserve: input => adjust(state, input, "reserve"),
    confirm: (input, observation) => adjust(state, input, "confirm", observation),
  });
}
