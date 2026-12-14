import { createAdjustmentLedger } from "@minikwave/verification-core";

const id = x => typeof x === "string" && x.length > 0 && x.trim() === x;
const money = x => typeof x === "string" && /^[1-9][0-9]*$/.test(x);
const held = reason => ({ status:"REVIEW", reason, dispatch:false });

// Audit only. Read trusted approvals and a complete, authenticated snapshot.
// Each local reservation is a simulation and must never reach a payment API.
export function replayRefunds(order, approvals, history, policy="receipt-only") {
  if (!id(order?.provider) || !id(order.orderId) || !id(order.transactionId) ||
      !money(order.paidMinor) || typeof order.currency!=="string" ||
      !/^[A-Z]{3}$/.test(order.currency) ||
      !["receipt-only","receipt-or-payment"].includes(policy) ||
      !Array.isArray(approvals) || !approvals.length) return held("context");
  const expected = new Map();
  let approved = 0n;
  for (const item of approvals) {
    if (!id(item?.reference) || expected.has(item.reference) || !money(item.amountMinor))
      return held("approval");
    expected.set(item.reference,item.amountMinor);
    approved += BigInt(item.amountMinor);
  }
  if (approved > BigInt(order.paidMinor)) return held("over-approved");
  const same = v => ["provider","orderId","transactionId","currency"].every(k=>v?.[k]===order[k]);
  if (!same(history) || history.paidMinor!==order.paidMinor || history.complete!==true ||
      !Array.isArray(history.rows)) return held("snapshot");
  const rows = new Map();
  const ids = new Set();
  let total = 0n;
  for (const row of history.rows) {
    if (!same(row) || row.status!=="succeeded" || !id(row.evidenceId) ||
        !expected.has(row.reference) || row.amountMinor!==expected.get(row.reference))
      return held("unmatched");
    if (ids.has(row.evidenceId) || rows.has(row.reference)) return held("duplicate");
    ids.add(row.evidenceId);
    rows.set(row.reference,row);
    total += BigInt(row.amountMinor);
  }
  if (history.refundedMinor!==String(total)) return held("balance");
  if (rows.size!==expected.size) return held("missing");

  // Validate the whole snapshot before constructing an ephemeral projection.
  const ledger = createAdjustmentLedger(order,policy);
  const decisions = [];
  for (const [reference,amountMinor] of expected) {
    const row = rows.get(reference);
    const identity = {action:"refund",adjustmentId:reference};
    const request = {...identity,operationId:reference,amountMinor,receipt:{...row,...identity}};
    const observation = {...row,...identity,operationId:reference};
    if (ledger.reserve(request).code!=="reserved") return held("reservation");
    const result = ledger.confirm(request,observation);
    const retry = ledger.reserve(request);
    if (!["partial","refunded"].includes(result.code) || retry.dispatch || retry.code!=="retry")
      return held("confirmation");
    decisions.push({code:result.code,remainingMinor:result.remainingMinor,replay:retry.code});
  }
  return {status:"MATCH",dispatch:false,decisions};
}
