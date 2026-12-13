# Recover a refund without sending it twice

Run from a source checkout with Node 24. No dependencies to install.

```sh
node examples/stripe-refunds/offline.mjs
# Optional. Supply STRIPE_SANDBOX_KEY as a private runtime secret.
node examples/stripe-refunds/run.mjs --stripe
```

The first command replaces fetch with an in-memory fixture. The second creates two new USD 10 test payments with [pm_card_visa](https://docs.stripe.com/testing) and uses Stripe API version 2024-06-20. It accepts only test keys. Each invocation creates a fresh experiment. Never pass existing orders, customer data or live credentials.

For Railway, select `Dockerfile.stripe-recovery` in a separate job, restart policy NEVER. The image runs offline by default. Use the second command as the start command with a test secret, or explicitly run `node examples/stripe-refunds/temporary.mjs --temporary YOUR_EMAIL` to request a temporary sandbox through the pinned Stripe CLI. That option supplies your email to Stripe, discards the isolated profile and keeps the test key in process memory. Do not enable it for repeated builds. A failed provisioning attempt is not a test pass.

| Test amount | Fault after Stripe success | Required recovery |
| --- | --- | --- |
| 1000 cents | Relay destroys HTTP socket without returning a refund ID | Discover one full refund |
| 300 cents | SIGKILL before the worker gets a response | Post the first partial once |
| 300 cents | SIGKILL after ledger confirmation and before posting | Find the distinct second partial and repair the posting |
| 400 cents | Normal response | Close the remaining balance |

Each order starts with a fresh paid intent and an empty refund list. The supervisor is a fault-injection relay, separate from the worker. It holds test credentials and only allows the new orders created in this run. A restarted worker scans the SQLite jobs table, with no refund ID or POST result as input. For each fault two fresh processes race with **read-only access to Stripe**. One posts and one observes the completed retry. Every step also retries in another process and challenges duplicate evidence and a duplicate adjustment. A posted job and its local accounting row commit together. The final check joins every Stripe ID to the correct row, with four unique refunds, 2000 cents and zero open jobs. Logs include only counts, stages and a digest of sorted refund IDs.

Before confirmation the adapter [lists all pages](https://docs.stripe.com/api/refunds/list), retrieves each refund and verifies the charge. Order, payment, charge, operation, adjustment, evidence, currency, amount, success status, earlier postings and cumulative totals must agree. Foreign, incomplete, pending, failed, ambiguous or missing records leave the job open. Investigate those with the provider. Never treat an empty list as permission to send. The idempotency key on a POST is an additional guard with [limited retention](https://docs.stripe.com/api/idempotent_requests).

## Scope

This is a small sandbox test harness. It assumes trusted, serialized approval per order and a private local relay. It exercises real OS worker termination on a shared SQLite file in a single running container. Files are temporary and deleted after the drill. It does not test loss of the host, independently durable storage on a new deployment, delayed failures after success or external downstream writes. A production integration needs authenticated approvals, persistent storage, review of unresolved reservations, refund lifecycle monitoring and a separate idempotent delivery contract for downstream effects. The test stops if history exceeds 32 rows or independent reads disagree.
