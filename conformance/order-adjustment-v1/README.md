# Order adjustments v1

A fixed, previously authenticated order can be refunded in several parts, or cancelled while unpaid. Run the public vectors in scenarios.json with both policies. These are decision tests with synthetic records. The test never sends a live refund or cancels a real order.

## Host contract

Start once with a trusted order ID, original transaction ID, uppercase three-letter currency and original paid amount in minor units. An unpaid order has paidMinor "0" and a null transaction ID. Start tracking before the first adjustment. Do not initialize an order with a reduced balance or omit earlier refunds. The scope is one order in one trusted merchant namespace. Use a separate private database per tenant. Never use untrusted IDs as file paths.

- The host authenticates the request and checks the actor's permissions. Supply independently trusted evidence and a stable adjustmentId for the approved refund or cancellation. Each retry keeps the same operationId, adjustmentId and evidence. Reissuing *all* identifiers for the same business event can defeat deduplication. A different, independently approved refund may legitimately have the same amount.
- The request includes operationId, adjustmentId, action, amountMinor, a required receipt and optionally a payment. Each record must bind the exact orderId, transactionId, currency, adjustmentId and action. Each record has its own nonblank evidenceId. The evidence represents approval for this adjustment. Do not reuse the original sale as refund authority.
- Match positive canonical decimal strings for refunds. A cancellation must specify "0". With receipt-only (the default), a receipt must specify the amount. With receipt-or-payment, a missing or null receipt amount may be supplied by the separately bound adjustment record. A supplied amount on either record must agree. Conflicting amounts stop the request. The host enforces freshness, authorization and per-provider limits.
- reserve returns dispatch true only for a newly reserved request. Validate before reserving. The unresolved reservation blocks all new effects for the order. Use the same stable key at the provider. Do not automatically resend on timeout, restart, an uncertain result or a failed local confirmation.
- After actually verifying a successful external result, call confirm with the original request and an authenticated observation. Supply status "succeeded", the order ID, original transaction ID, currency, both operation and adjustment IDs, action and exact amount. Do not synthesize the observation from the request. Unconfirmed outcomes keep the reservation pending. Investigate any discrepancies or declined requests externally. This API has no automatic release or retry-after-failure path.
- On a later reserve, retry means reuse a previously confirmed result without dispatch. The returned balance always reflects current state. Changed fields under the same operation cause retryConflict. A new operation reusing the adjustment ID or a proof causes duplicateAdjustment or duplicateEvidence. A settled operation can be retried even after the balance reaches zero.
- A refund at the remaining balance closes the order. A smaller amount produces partial. Amounts above the balance fail overBalance. Paid orders use refunds, an unpaid order may be cancelled. Refunded and cancelled orders are closed. A pending order status means unpaid. A pending decision code means the outcome of a prior operation is unknown.

## API

```js
import { openSqliteAdjustmentLedger } from "@minikwave/verification-core/sqlite";

// The host supplies the trusted order, verified request and provider integration.
const ledger = openSqliteAdjustmentLedger(dbPath, order, "receipt-only");
try {
  const step = ledger.reserve(request);
  if (step.dispatch) {
    const observed = await executeAndVerifyOnce(request);
    const result = ledger.confirm(request, observed);
    if (result.code === "unconfirmed") await alertReviewer();
  }
} finally {
  ledger.close();
}
```

Use createAdjustmentLedger from the root export for isolated process-local simulations. The SQLite implementation uses an immediate transaction around each state transition and stores order metadata, normalized evidence identifiers and amounts. Protect the file. This is a per-order snapshot intended for bounded histories. Keep the original order and policy fixed. The ledger does not atomically commit with an external provider, prove external settlement or enforce permissions.

## Fixture format

Each row is a fresh order. Run requests in order. Under receipt-only compare the final code for each step against expected. Under receipt-or-payment use supplement if present, otherwise expected. Only partial, refunded and cancelled entail one successful external invocation. All other codes leave state unchanged. Compare state and remaining balance after every request. There are 36 scenarios and 88 steps per policy. No price conversion or floating-point arithmetic is required by the contract.
