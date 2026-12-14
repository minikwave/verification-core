# Replay approved refunds without sending money

A buyer pays 50 cents. The provider returns two refunds of 20 and 30 cents, newest first. A worker crashed before saving one response. Is the purchase fully refunded? Should any request be sent again?

Run this example from the repository root with Node 22.14 or 24. All fixtures use synthetic IDs. It has no network, credential or database dependency.

```sh
node --test examples/refund-readback/readback.test.mjs
```

The tests use both capture policies. They report the same outcome when each refund receipt includes its amount. Expected balances are 30 and 0 cents in approval order. Both immediate replays return `retry`. Each negative case returns `REVIEW` without intermediate decisions.

## Connect a provider

1. Retrieve the order and approvals from a trusted source independent of the payment lookup. The order binds a provider, order ID, transaction ID, uppercase currency and captured minor units. Each approval has an immutable reference and amount. Keep all minor units as canonical decimal strings.
2. Authenticate the provider and account. Read the original charge, all pages of refunds for that charge, and current statuses. Verify each transaction link, mode, ownership and currency before normalizing. For Stripe test mode, check the PaymentIntent and Charge. A [Refund](https://docs.stripe.com/api/refunds/object) can omit the mode field. An explicit live flag or a mismatched charge must stop a sandbox audit.
3. Map provider values into the snapshot in [the test](readback.test.mjs). The history includes the observed order fields, aggregate refunded amount, rows, and a completeness assertion. Each row must carry its own verified binding, provider refund ID as evidenceId, approved reference, settled status and amount. Preserve contradictions. Never fill a missing observation with the expected value.
4. Run `replayRefunds(order, approvals, history, policy)`. Compare on a stable snapshot. A list read racing a refund update can require a fresh read.

`MATCH` describes the approved set at read time. The charge may still have a balance. `REVIEW` means retain the observations and resolve the discrepancy. If a provider times out, look up the original operation before considering another provider. A missing row gives no permission to resend.

The internal ledger is an ephemeral simulation. It checks reservations, confirmations and retries. The function never exposes a dispatch capability. It cannot authenticate provider responses, substitute for durable idempotency, or detect a later failure without a fresh read.
