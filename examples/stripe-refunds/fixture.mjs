import { DatabaseSync } from "node:sqlite";
import { metadata } from "./journal.mjs";

// Explicit offline fault fixture. Provider records live separately from work.sqlite.
// An independent payment in production would be verified through the remote API.
export function fixture(root, recovering) {
  const db = new DatabaseSync(root + "/fixture.sqlite");
  db.exec("PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS refunds(id TEXT PRIMARY KEY, payload TEXT)");
  const calls = { intents: 0, refunds: 0, reads: 0 };
  return {
    calls,
    close:()=>db.close(),
    async create(orderId) {
      if (recovering) throw Error("Unexpected create");
      const n = ++calls.intents;
      return { orderId, currency: "USD", transactionId: "pi_" + n, charge: "ch_" + n, paidMinor: "1000" };
    },
    async send(order, input) {
      if (recovering) throw Error("Unexpected send");
      const status = order.orderId.endsWith("-pending") ? "pending" : "succeeded";
      const item = { id: "re_" + ++calls.refunds, object: "refund", charge: order.charge,
        currency: "usd", amount: +input.amountMinor, metadata: metadata(order, input),
        payment_intent: order.transactionId, status };
      db.prepare("INSERT INTO refunds VALUES(?,?)").run(order.transactionId, JSON.stringify(item));
      return status;
    },
    async read(order) {
      calls.reads++;
      const row = db.prepare("SELECT payload FROM refunds WHERE id=?").get(order.transactionId);
      const item = row ? JSON.parse(row.payload) : null;
      if (recovering && item && order.orderId.endsWith("-late"))
        Object.assign(item, { status: "failed", failure_reason: "declined", failure_balance_transaction: "txn_1" });
      if (recovering && item && order.orderId.endsWith("-pending")) item.status = "succeeded";
      const total = item?.status === "succeeded" ? item.amount : 0;
      const charge = { id: order.charge, object: "charge", currency: "usd", amount: 1000,
        amount_captured: 1000, paid: true, captured: true, status: "succeeded", livemode: false,
        amount_refunded: total, refunded: total === 1000, metadata: { order: order.orderId },
        payment_intent: order.transactionId };
      return { refunds: item ? [item] : [], charge };
    },
  };
}
