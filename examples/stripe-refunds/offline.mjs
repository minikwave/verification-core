import assert from "node:assert/strict";
import { run } from "./run.mjs";
import { stripe } from "./provider.mjs";
import { reconcile, request, metadata } from "./journal.mjs";

// Exercise the actual HTTP encoder, pagination and decoder without network access.
const intents = new Map(), all = [], keys = new Set();
let pages = 0;
globalThis.fetch = async (raw, { method, headers, body, redirect }) => {
  const u = new URL(raw);
  assert.equal(u.origin, "https://api.stripe.com");
  assert.equal(redirect, "error");
  const path = u.pathname.slice(4);
  const respond = obj => Response.json(obj, { headers: { "request-id": "offline" } });
  if (method === "POST") {
    const key = headers["Idempotency-Key"];
    assert.ok(key && !keys.has(key));
    keys.add(key);
    if (path === "payment_intents") {
      const id = "pi_" + intents.size;
      assert.equal(body.get("payment_method"), "pm_card_visa");
      const intent = { object: "payment_intent", livemode: false, id, latest_charge: "ch_" + intents.size,
        metadata: { order: body.get("metadata[order]") }, currency: body.get("currency"),
        amount: +body.get("amount"), amount_received: 1000, status: "succeeded" };
      intents.set(id, intent);
      return respond(intent);
    }
    assert.equal(path, "refunds");
    const intent = intents.get(body.get("payment_intent"));
    all.push({ id: "re_" + all.length, object: "refund", status: "succeeded",
      charge: intent.latest_charge, payment_intent: intent.id, amount: +body.get("amount"), currency: "usd",
      metadata: Object.fromEntries(["operation", "order", "adjustment", "evidence"].map(k =>
        [k, body.get("metadata[" + k + "]")])) });
    return respond(all.at(-1));
  }
  assert.equal(method, "GET");
  if (path === "refunds") {
    const list = all.filter(r => r.payment_intent === u.searchParams.get("payment_intent")).reverse();
    const cursor = u.searchParams.get("starting_after");
    if (cursor) pages++;
    const offset = cursor ? list.findIndex(r => r.id === cursor) + 1 : 0;
    return respond({ object: "list", data: list.slice(offset, offset + 2), has_more: list.length > offset + 2 });
  }
  if (path.startsWith("refunds/")) return respond(all.find(r => path === "refunds/" + r.id));
  const i = [...intents.values()].find(x => path === "charges/" + x.latest_charge);
  const refunded = all.filter(r => r.charge === i.latest_charge).reduce((n,r) => n + r.amount, 0);
  return respond({ ...i, id: i.latest_charge, object: "charge", paid: true, captured: true,
    payment_intent: i.id, amount_captured: 1000, amount_refunded: refunded, refunded: refunded === 1000 });
};
assert.throws(() => stripe("invalid"));
const summary = await run(stripe("rk_test_offline"));
assert.ok(pages > 0);
assert.equal(keys.size, 6);
const order = { orderId: "shop", transactionId: "pi_A", charge: "ch_A", paidMinor: "1000", currency: "USD" };
const input = request(order, "A", 300);
const row = { id: "re_A", object: "refund", payment_intent: "pi_A", charge: "ch_A", amount: 300,
  status: "succeeded", currency: "usd", metadata: metadata(order, input) };
const charge = { object: "charge", id: "ch_A", payment_intent: "pi_A", amount: 1000, amount_captured: 1000,
  livemode: false, status: "succeeded", currency: "usd", paid: true, captured: true, amount_refunded: 300,
  refunded: false, metadata: { order: "shop" } };
const check = (refunds, override = {}, refundId = null) =>
  reconcile(order, [{ input, refundId }], { charge: { ...charge, ...override }, refunds });
assert.equal(check([row]).get(input.operationId), row.id);
const holds = [
  check([]), check([row, row]), check([row, { ...row, id: "re_B" }]),
  check([row], { amount_refunded: 0 }), check([row], { livemode: true }), check([row], {}, "re_old"),
  ...[{ status: "pending" }, { status: "failed" }, { status: "canceled" }, { payment_intent: "pi_B" },
    { amount: 301 }, { charge: "ch_B" }, { currency: "eur" }, { metadata: null },
    ...Object.keys(row.metadata).map(k => ({ metadata: { ...row.metadata, [k]: "other" } }))
  ].map(patch => check([{ ...row, ...patch }])),
];
for (const held of holds) assert.equal(held, null);
console.log("REFUND_OFFLINE_PASS", holds.length, "holds", summary.posted, "postings", pages, "continuations");
