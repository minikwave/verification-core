import { metadata } from "./journal.mjs";

// Only synthetic test intents. Resuming a test requires a trusted persisted descriptor.
export function stripe(key) {
  if (!/^(sk|rk|rkcs)_test_[a-zA-Z0-9]+$/.test(key)) throw Error("Test key required");
  const calls = { intents: 0, refunds: 0, lists: 0, details: 0, charges: 0 };
  async function api(kind, endpoint, data, idem) {
    calls[kind]++;
    const response = await fetch("https://api.stripe.com/v1/" + endpoint, {
      method: data ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(20000),
      headers: { "Stripe-Version": "2024-06-20", Authorization: "Bearer " + key,
        ...(idem && { "Idempotency-Key": idem }) },
      body: data && new URLSearchParams(data),
    });
    if (!response.ok || !response.headers.get("request-id")) {
      throw Error("Stripe " + kind + " HTTP " + response.status);
    }
    return response.json();
  }
  const owned = new Map();
  function scope(order) {
    if (owned.get(order.transactionId) !== JSON.stringify(order)) throw Error("Unknown order");
  }
  return {
    calls,
    async create(orderId, method = "pm_card_visa") {
      if (!["pm_card_visa", "pm_card_pendingRefund", "pm_card_refundFail"].includes(method))
        throw Error("Unknown test instrument");
      const intent = await api("intents", "payment_intents", {
        amount: "1000", currency: "usd", "payment_method_types[]": "card",
        payment_method: method, confirm: "true", "metadata[order]": orderId,
      }, "payment-" + orderId);
      if (intent.object !== "payment_intent" || intent.livemode !== false ||
          intent.status !== "succeeded" || intent.amount_received !== 1000 || intent.amount !== 1000 ||
          intent.currency !== "usd" || intent.metadata?.order !== orderId ||
          !/^pi_[a-zA-Z0-9]+$/.test(intent.id) || !/^ch_[a-zA-Z0-9]+$/.test(intent.latest_charge)) {
        throw Error("Unexpected payment");
      }
      const order = { orderId, transactionId: intent.id, charge: intent.latest_charge,
        currency: "USD", paidMinor: "1000" };
      owned.set(intent.id, JSON.stringify(order));
      return order;
    },
    async resumeFixture(order) {
      if (!/^pi_[a-zA-Z0-9]+$/.test(order.transactionId) || !/^ch_[a-zA-Z0-9]+$/.test(order.charge) ||
          !/^vc-partials-[0-9a-f-]{36}$/.test(order.orderId)) throw Error("Unknown test run");
      const intent = await api("intents", "payment_intents/" + order.transactionId);
      if (intent.object !== "payment_intent" || intent.id !== order.transactionId ||
          intent.livemode !== false || intent.status !== "succeeded" || intent.amount !== 1000 ||
          intent.amount_received !== 1000 || order.paidMinor !== "1000" || order.currency !== "USD" ||
          intent.currency !== "usd" || intent.latest_charge !== order.charge ||
          intent.metadata?.order !== order.orderId) throw Error("Test order changed");
      owned.set(intent.id, JSON.stringify(order));
    },
    async send(order, input, monitor = false) {
      scope(order);
      const data = { payment_intent: order.transactionId, amount: input.amountMinor };
      for (const [k, v] of Object.entries(metadata(order, input))) data["metadata[" + k + "]"] = v;
      const result = await api("refunds", "refunds", data, "refund-" + input.operationId);
      if (result.object !== "refund" || (!monitor && result.status !== "succeeded")) throw Error("Refund not successful");
      if (monitor) return result.status;
      // Never give the recovery worker the id or a copy of this response.
    },
    async read(order, monitor = false) {
      if (monitor) {
        if (!/^pi_[a-zA-Z0-9]+$/.test(order.transactionId) || !/^ch_[a-zA-Z0-9]+$/.test(order.charge))
          throw Error("Invalid persisted identity");
      } else scope(order);
      const refunds = [], seen = new Set();
      // Small page size deliberately exercises pagination on the third partial.
      const params = new URLSearchParams({ payment_intent: order.transactionId, limit: "2" });
      for (;;) {
        const page = await api("lists", "refunds?" + params);
        if (page.object !== "list" || !Array.isArray(page.data) ||
            typeof page.has_more !== "boolean" || (page.has_more && !page.data.length)) throw Error("Bad page");
        for (const item of page.data) {
          if (!/^re_[a-zA-Z0-9]+$/.test(item.id) || seen.has(item.id) || seen.size >= 32 ||
              item.payment_intent !== order.transactionId || item.charge !== order.charge ||
              (!monitor && item.status !== "succeeded")) throw Error("Ambiguous list");
          seen.add(item.id);
          const detail = await api("details", "refunds/" + item.id);
          if (["id", "object", "amount", "currency", "payment_intent", "charge", "status", "failure_reason", "failure_balance_transaction"].some(k =>
            item[k] !== detail[k]) || ["operation", "order", "adjustment", "evidence"].some(k =>
            item.metadata?.[k] !== detail.metadata?.[k])) throw Error("Conflicting refund");
          refunds.push(detail);
          params.set("starting_after", item.id);
        }
        if (!page.has_more) break;
      }
      const c = await api("charges", "charges/" + order.charge);
      // Narrow the data crossing the test relay to reconciliation evidence.
      const fields = ["id", "object", "livemode", "paid", "captured", "status", "payment_intent",
        "metadata", "currency", "amount", "amount_captured", "amount_refunded", "refunded"];
      return { refunds, charge: Object.fromEntries(fields.map(k => [k, c[k]])) };
    },
  };
}
