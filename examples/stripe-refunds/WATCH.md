# A durable refund watch

Use one SQLite file per trusted merchant on persistent storage. This is a new workflow with its own reservations. Do not dispatch the same payment through another ledger. Existing adjustment or capture history is not imported. The host authenticates users, authorizes each receipt, verifies provider reads and schedules the watch, including successful rows. Use Node 24.22 or later.

```js
import { openSqliteRefundWatch } from "@minikwave/verification-core/sqlite";

const db = openSqliteRefundWatch("/data/merchant.sqlite", { reviewAfterMs: 86400000 });
try {
  // Use a stable, approved operationId as part of the provider's idempotency key.
  if (db.reserve(order, input) === "reserved") await sendOnce(input);
} finally { db.close(); }
```

The receipt-only request format is the same as [order adjustments](../../conformance/order-adjustment-v1/README.md). Pass a paid order, refund action and the full receipt. Use canonical positive integer minor amounts as strings. Reuse after a restart returns retry for an identical approval. Conflicting IDs or another outstanding obligation prevent a new dispatch. An unresolved operation is never a license to send again, including when its provider history is empty.

```js
// Example host loop. The adapter must bind the order, charge and every expected
// refund to trusted evidence. Pass null if the provider read cannot be verified.
for (const job of db.jobs()) {
  let proof = null;
  try { proof = await verifiedProviderRead(job); } catch { /* unavailable */ }
  const outcome = db.observe(job.input.operationId, job.version, proof);
  if (outcome === "stale") continue; // reload and read again on the next pass
}
for (const ticket of db.sweep()) {
  if (!ticket.owner) db.claim(ticket.op, authenticatedOperatorId);
}
```

These are integration snippets. The host supplies the order, request, authenticated operator and both network functions. Run the scanner and the deadline sweep independently of the dispatch process. Set the interval for your operational policy. An unchanged deadline survives restarts. The sample uses the system clock and assumes a reliable time source.

| Observation | Durable outcome |
| --- | --- |
| Missing, pending or unavailable | Keep the original deadline. Open one review on expiry. Do not retry the POST. |
| Wrong binding or ambiguous identity | Record an exception. Hold the order for fresh evidence. |
| requires_action or canceled | Open a case without crediting the customer. |
| Verified succeeded | Store one local refund entry and close the open investigation. Continue checking this refund. |
| Verified failed after success | Require a matching refund ID, failure reason and reversal transaction ID. Write one negative entry and open the follow-up in one transaction. |
| Failed without a previous success | Record the failure without subtracting money twice. |

The amount in entries is the signed amount refunded, in minor units. A compensating entry reverses a local posting. **It does not pay the customer.** A case owner must reconcile the failure with the provider and arrange any necessary alternate refund through a separate approved process. Failure and cancellation cases stay visible. A failed case can close through the [optional payout review](RESTORE.md) with matching external evidence. There is no automatic settlement or administrative override. A claim is a local assignment, not proof the person is authorized or has completed the task. The host must restrict access to the SQLite file, account for open cases, and independently authorize any external action.

## Tests

Run `node --test test/refund-watch.test.js` from the checkout. The suite uses a controlled clock for 24 hours and 30 days. It tests a stale reader, identity collisions, multiple partials, a forced SQLite rollback and repeated failure notifications. Run `node examples/stripe-refunds/race.mjs` for an eight-process contention test. The package check repeats both after installing the tarball.

## Railway replacement exercise

Use one disposable QA service, no public endpoint, one replica, restart policy NEVER, a dedicated volume mounted at /data and a fresh directory for each independent experiment. The base image is Dockerfile.stripe-recovery. Run the three commands below in **three separate deployments**, starting as root only to prepare the dedicated directory. The runner drops its privileges before opening the database. Each later deployment verifies both the Railway deployment and replica IDs changed, the volume name is unchanged and SQLite passes integrity_check. It checks a random experiment ID and durable ledger digest. Do not reuse an existing merchant database.

```sh
node examples/stripe-refunds/volume.mjs --temporary --fixture
node examples/stripe-refunds/volume.mjs --recover --fixture
node examples/stripe-refunds/volume.mjs --audit --fixture
```

The fixture keeps its synthetic provider in a separate file. A process is killed after the last remote response but before recording it. An extra approved operation is deliberately interrupted before sending. The recovery job polls, without dispatching, until the late failure and delayed success are known, the missing row passes the 60-second demo deadline and both open cases are claimed. Wait for the recovered log before deploying the audit. An existing seed file prevents another first-use send. Inspect logs for the required milestones even when the platform reports success.

For the opt-in Stripe sandbox, replace the first --fixture with your email for the Stripe CLI and omit --fixture in both later commands. Set VC_QA_WRAP privately to a fresh random 32-byte hex wrapping key. Keep it available only for seeding and recovery. The CLI profile is deleted. Its test credential is encrypted with AES-256-GCM on the QA volume for cross-instance use. The recovery job refuses credentials older than an hour and removes the encrypted file on success. Retire the wrapping secret afterwards. If interrupted, reconcile before cleanup. Never send the key, raw provider IDs or claim URL to logs.

The [Stripe test payment methods](https://docs.stripe.com/testing#refunds) model a late failure, a pending refund and a successful refund. Each fixture uses a separate charge and only one intended refund per charge. The example matches the full list, detail and charge totals, including the [failure balance transaction](https://docs.stripe.com/refunds#failed-refunds). The library accepts multiple partials. A real adapter must validate the whole history of each charge. This drill does not cover volume destruction, backups, bank settlement or completion of alternative customer reimbursement.

If the CLI is rate limited, do not count a guarded restart as a completed experiment. Wait for the provider's limit to clear. A previously empty initialization may be retried once by adding --retry-empty after the email. The runner refuses any stored credential, fixture row or refund history. As an alternative to the CLI, pass --test-key in place of the email and privately supply STRIPE_SANDBOX_KEY only for the seed deployment. The same test-only checks and data isolation apply. Never pass a key as a command argument.

For a new set of fresh synthetic payments only, the three commands accept the same optional --experiment=NAME flag after the other arguments. Use a non-secret name with lowercase letters, digits or hyphens (up to 32 characters). Preserve the scope through all three deployments. Changing it does not recover an existing experiment.

### Reopened cases

An unresolved case retains its owner across repeated observations. A new failure after resolution reopens the case without an owner. The previous assignment stays in history. Require a fresh claim by an authorized operator before proposing any alternative payout. This rule applies to new transitions and leaves existing open cases intact.

See [multiple partial refunds after a volume restore](PARTIALS.md) for the independent PostgreSQL registry drill.
