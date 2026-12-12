// Deliberately narrow sandbox adapter. Only synthetic, manually captured
// USD 2.00 card authorizations created by this example are eligible.
import { decideCapture } from "@minikwave/verification-core";

const amount = 200;
const windowMs = 23 * 60 * 60 * 1000;

export function stripeSandbox({ key, scope, onRequest = () => {} }) {
  if (!/^(?:sk|rk|rkcs)_test_[a-zA-Z0-9]+$/.test(key) || !/^[a-f0-9]{32}$/.test(scope)) {
    throw new Error("Expected a Stripe sandbox key and an isolated scope");
  }
  function path(id) {
    if (!/^pi_[a-zA-Z0-9]+$/.test(id)) throw new Error("Invalid PaymentIntent");
    return "/payment_intents/" + id;
  }
  async function call(endpoint, data, idempotencyKey) {
    const method = data ? "POST" : "GET";
    const headers = { "Stripe-Version": "2024-06-20", Authorization: "Bearer " + key };
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    const response = await fetch("https://api.stripe.com/v1" + endpoint, {
      method, headers, body: data && new URLSearchParams(data),
      signal: AbortSignal.timeout(20000), redirect: "error",
    });
    const body = await response.json();
    const requestId = response.headers.get("request-id");
    onRequest({ method, endpoint, status: response.status, requestId });
    if (!response.ok) {
      throw new Error("Stripe " + response.status + " " + (body.error?.code ?? body.error?.type) + " " + requestId);
    }
    if (body.livemode !== false && body.object !== "list") throw new Error("Expected sandbox data");
    return { body, serverMs: Date.parse(response.headers.get("date")) };
  }
  async function authorize(label) {
    if (!/^[a-z-]{1,32}$/.test(label)) throw new Error("Expected a synthetic order label");
    const { body } = await call("/payment_intents", {
      amount: String(amount), currency: "usd", capture_method: "manual", confirm: "true",
      payment_method: "pm_card_visa", return_url: "https://example.com/stripe-test",
      "metadata[verification_core]": scope, "metadata[scenario]": label,
    }, "vc-auth-v2-" + scope + "-" + label);
    if (body.status !== "requires_capture") throw new Error("No test authorization");
    return body.id;
  }
  async function inspect(id) {
    const { body: pi, serverMs } = await call(path(id) + "?expand[]=latest_charge");
    const charge = pi.latest_charge;
    if (pi.id !== id || pi.metadata?.verification_core !== scope || pi.capture_method !== "manual"
        || pi.currency !== "usd" || pi.amount !== amount || charge?.livemode !== false
        || charge.payment_intent !== id || !/^ch_[a-zA-Z0-9]+$/.test(charge.id)
        || charge.currency !== pi.currency || charge.amount !== pi.amount || charge.amount_refunded !== 0
        || charge.disputed !== false || charge.paid !== true) throw new Error("Unexpected Stripe authorization");
    const age = serverMs - pi.created * 1000;
    const expiry = charge.payment_method_details?.card?.capture_before * 1000;
    const uncaptured = pi.status === "requires_capture" && charge.captured === false
      && charge.amount_captured === 0 && pi.amount_received === 0 && pi.amount_capturable === amount;
    const captured = pi.status === "succeeded" && charge.captured === true
      && charge.amount_captured === amount && pi.amount_received === amount && pi.amount_capturable === 0;
    const eligible = uncaptured && age >= 0 && age < windowMs && serverMs + 60000 < expiry;
    return {
      operationId: pi.id, transactionId: charge.id, currency: charge.currency.toUpperCase(),
      amountMinor: String(charge.amount), eligible, captured, status: pi.status,
      amountReceived: pi.amount_received, capturedAmount: charge.amount_captured,
    };
  }
  async function lookup(id, attempt) {
    const { transactionId, amountMinor, currency, eligible, captured } = await inspect(id);
    const binding = { operationId: id, transactionId, amountMinor, currency, reference: transactionId };
    if (captured) {
      const receipt = { transactionId, currency, amountMinor };
      const decision = decideCapture({
        expectedTransactionId: transactionId, expectedAmountMinor: String(amount), receipt,
      }, "USD", "receipt-only");
      if (!decision.mayContinue) throw new Error("Receipt check failed");
      return { ...binding, status: "completed", result: { charge: transactionId } };
    }
    // A positive authorization state with zero captured is evidence. Absence,
    // timeout, stale authorization or an ambiguous second send is never enough.
    if (eligible && attempt === 1) return { ...binding, status: "not-processed", attempt: 1 };
    return { ...binding, status: "pending" };
  }
  async function admit(ledger, id) {
    const { eligible, transactionId, currency, amountMinor } = await inspect(id);
    if (!eligible) throw new Error("Expected an unexpired, uncaptured test authorization");
    const binding = { transactionId, currency, amountMinor };
    // Reserve the authorization proof. It is not a receipt until capture.
    return ledger.claim({
      operationId: id, evidenceIds: [transactionId], binding,
      fingerprint: JSON.stringify(["stripe-test-manual", scope, id, transactionId, currency, amountMinor]),
    });
  }
  async function executeOnce(id, attempt, authorizeSend) {
    const state = await inspect(id);
    if (state.captured) return;
    if (!state.eligible) throw new Error("Capture window closed");
    authorizeSend?.();
    await call(path(id) + "/capture", { amount_to_capture: String(amount) }, "vc-capture-v2-" + id);
  }
  async function audit(id) {
    const state = await inspect(id);
    const { body } = await call("/charges?payment_intent=" + id + "&limit=100");
    if (body.has_more !== false || body.data.some(c => c.livemode !== false || c.payment_intent !== id)) {
      throw new Error("Incomplete or untrusted charges");
    }
    const captures = body.data.filter(c => c.captured);
    return { ...state, chargeCount: body.data.length, capturedCount: captures.length,
      totalCaptured: captures.reduce((n, c) => n + c.amount_captured, 0) };
  }
  return { authorize, admit, lookup, executeOnce, audit };
}
