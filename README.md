# Verification Core

**Check what an agent received before it moves on.**

A small, dependency-free, deterministic JavaScript library with TypeScript declarations for checking agent tool results before allowing the next action. Adapted from the verification concepts used in Blockwave Labs' SoftAgent TypeScript project. This is a new independent, early-stage implementation, not a copy of the full internal runtime.

[Pick a first contribution](https://github.com/minikwave/verification-core/issues/8) · [Replay a tool adapter](conformance/post-capture-v1/README.md) · [Roadmap](https://github.com/minikwave/verification-core/blob/main/ROADMAP.md)

## Build an adapter for your tool

[Declare post-capture v1 support](exchange/ADAPTER.md) before running a private comparison. The same 104 evaluations are pinned for the v0.1.0 and v0.2.0 packages. Profile checks cover the evidence protocol only.

## First check in 30 seconds

Use Node.js 22.14+ or 24 and a current source checkout. The bundled example is the same synthetic case you can download from [Receipt Lab](https://receipt-lab-production.up.railway.app/#case=bound-fallback). No install, account, network or wallet is needed to run the check.

```sh
node scripts/check-case.mjs examples/receipt-case.json
```

Expect `SYNTHETIC_CASE_MATCH bound-fallback`. The receipt lacks an amount. The receipt-only policy stops. The second policy continues because the independent payment record matches. Exit 0 confirms the reproduction, even when a policy says stop. No payment is authorized.

[Check another file, use JSON in CI, or import the checker from an installed package](docs/case-file.md) · [한국어 안내](docs/case-file.md#한국어)

[Get v0.2.0 from GitHub Releases](https://github.com/minikwave/verification-core/releases/tag/v0.2.0) for the installed `verification-case` command, the typed `@minikwave/verification-core/case` import and a complete replay report. The example integrations that pin v0.1.0 still use their original archive.

[Try the x402receipts integration](examples/x402-receipts/README.md) with synthetic HTTP requests and two recorded SDK versions. The example covers missing prices, conflicting evidence and repeated delivery without a wallet.

[Compare missing observations with Agent Payment Evidence Lab](examples/evidence-lab/README.md). Run its analyzer on a pinned example, remove only the HTTP capture or only the payment verification, and see which checks require review.

## Did the buyer receive the paid report?

A provider signed a receipt, but the response disappeared. Should the agent pay again? The [signed x402 walkthrough](examples/work-receipt-review/README.md) checks the transfer, the work and the later settlement independently. Reuse the original payment for a recovered result. Stop if another request claims it.

```sh
cd examples/work-receipt-review
npm ci --prefix . --ignore-scripts --no-audit --no-fund
npm test
node walkthrough.mjs
```

This isolated example runs 87 tests against the published package and the x402 SDK. It uses synthetic records, temporary Ed25519 keys and no wallet. [Compare a missing amount under both policies](examples/work-receipt-review/results.json). An anchor in the simulated settlement record cannot establish that a merchant received funds.

[Verify a delivered file locally](examples/delivered-file/README.md) against the order and an independent quality decision. The streaming check works on PDFs, videos and reports. No wallet or account is required.

## Check your own order export offline

[Compare two independently exported files](examples/partner-orders/README.md) in a release test. This optional adapter runs against the pinned v0.1.0 package, reports row numbers and reason codes, and never authorizes payments. A normalized read and an expected order must come from different trust boundaries.

[Reproduce both policies on Railway](docs/railway.md) in a private one-off service and compare the synthetic result with your own checkout. [Preview the Railway template](https://railway.com/deploy/uv7FbL) before deploying. Railway usage may incur charges.

[Run all 104 checks offline](docs/railway.md#carry-the-replay-to-another-machine) with a portable folder, or use the small root Dockerfile for a one-off replay. No account or running server is needed for the offline check.

[Check one downloaded Receipt Lab case](docs/case-file.md) against both policies, including every retry.

## Install the tagged release

Download `minikwave-verification-core-0.2.0.tgz`, `receipt-case.json`, `replay.json` and `SHA256SUMS.txt` from [v0.2.0](https://github.com/minikwave/verification-core/releases/tag/v0.2.0). Verify all three SHA-256 digests in a fresh directory before installing. Run from that directory.

```sh
npm install --prefix . --offline --ignore-scripts --no-audit --no-fund ./minikwave-verification-core-0.2.0.tgz
node node_modules/@minikwave/verification-core/scripts/check-case.mjs --json ./receipt-case.json
node node_modules/@minikwave/verification-core/examples/replay.mjs --verify ./replay.json
```

| Feature | Runtime |
| --- | --- |
| In-memory checks, capture decisions and offline replay | Node.js 20+ |
| SQLite refund watch, duplicate claims, external recovery and review | Node.js 22.14+ with built-in SQLite |
| Local SQL work handlers | Requires the native SQLite authorizer. Use Node.js 24.22.3 or a compatible build. |

The local handler rejects unsupported runtimes before running application SQL. The Node 22.14 test job still exercises external recovery, duplicate ownership, refund integrity and the installed package. On that runtime the refund scan reads one table into memory at a time. The optional checkout snapshot example uses SQLite VACUUM INTO on builds without the native backup API. A logical copy can have a different file digest. Retain the newly returned digest separately.

## Verify a decision in under a minute

If a receipt omits the amount but a second authenticated record supplies it, should an agent continue? Try both policies on the same data. Use Node.js 24 and a checkout or source ZIP. No package installation, accounts, payment keys or network access are needed after downloading.

```sh
node examples/replay.mjs
node examples/replay.mjs --json > replay.json
node examples/replay.mjs --verify replay.json
```

The first command should report **52 scenarios × 2 policies = 104 evaluations**. Seven scenarios change a diagnostic or decision. Only three change whether the workflow can continue. See `payment-fallback`, `bound-fallback` and `fallback-retry-and-reuse` in the report. An allowed retry reuses a result. It does not authorize another charge.

The last command recomputes every decision and checks the parsed report, including the ordered cases and SHA-256 digests of the UTF-8 inputs and decision code (LF line endings). Exit 1 indicates failure. Use a trusted checkout at the same revision and a fresh process. The report is unsigned and contains only synthetic results. Replaying it cannot establish a real payment, external adoption or independent verification. For an independent implementation, use the [input-only exchange](exchange/README.md).

**Contributing a counterexample?** Include the revision, Node version, policy and first differing case. Keep private inputs out of issues. See [contributing](https://github.com/minikwave/verification-core/blob/main/CONTRIBUTING.md) and [security](https://github.com/minikwave/verification-core/blob/main/SECURITY.md).

## Bring your own tool

[Exchange input and result files](exchange/README.md) to compare both evidence policies without sharing a verifier. A reviewer issues 104 synthetic requests. The developer only needs the input file, [decision contract](exchange/CONTRACT.md) and license. Return decisions from any language. The reviewer scores both policies without executing contributor code. [Audit two rounds](exchange/README.md#audit-a-saved-result-and-compare-independent-rounds) to pinpoint a changed decision, diagnostic or retry classification even when the scores match.

Run the [WooCommerce PayPal IPN experiment](examples/woocommerce/README.md) to separate the gateway’s native decision from the application’s amount, identity and evidence-use checks. It uses a fresh input-only participant and an independent scoring stage.

## Refunds, partial refunds and unpaid cancellations

[Reserve one adjustment and confirm a verified result](conformance/order-adjustment-v1/README.md). Only a fresh reservation permits a dispatch. An exact retry reuses the confirmed result. The [WooCommerce experiment](examples/woocommerce-adjustments/README.md) checks both policies in an input-only PHP and Python build with simulated provider calls, concurrent submissions and interrupted processing.

## Library quickstart (Node.js 20+ for pure checks, Node.js 24 for the full suite)

```sh
git clone https://github.com/minikwave/verification-core.git
cd verification-core
npm run build
npm test
node examples/summary.mjs
```

```js
import { verifyOutcome } from "./src/index.js";

const profile = {
  id: "summary", version: "1",
  checks: [{ id: "schema", validate: ({ output }) =>
    typeof output?.summary === "string" && output.summary.length > 0 }]
};

const decision = verifyOutcome({
  execution: { status: "succeeded", output: { summary: "Example." } },
  profile
});
if (!decision.mayContinue) {
  // Block or escalate to a human; never proceed on uncertain evidence.
}
```

- PASS: every required check passed.
- BLOCK: an explicit failure or invalid policy was found.
- REVIEW: execution or required evidence could not be established.
- Optional checks are reported; they never override required failures.

## Does a payment record fill a missing receipt amount?

After a successful fixed-price capture, pass the expected transaction ID, amount and currency from trusted application state. Authenticate receipt and payment records independently. Choose the policy in application code.

```js
import { decideCapture } from "@minikwave/verification-core";

const input = {
  expectedTransactionId: "cap-A",
  expectedAmountMinor: "200",
  receipt: { transactionId: "cap-A", currency: "USD" },
  payment: { transactionId: "cap-A", currency: "USD", amountMinor: "200" },
};
decideCapture(input, "USD", "receipt-or-payment"); // { mayContinue: true, failedChecks: [] }
decideCapture(input, "USD", "receipt-only");       // { mayContinue: false, failedChecks: ["amount"] }
```

Both policies require a receipt and check the transaction ID and currency on **every supplied record**. Changing the payment's currency to EUR or its ID to another capture blocks both policies even when the amount matches. Both report missing or conflicting fields by name in `failedChecks`. IDs are opaque and case-sensitive.

The default `receipt-or-payment` policy accepts the payment amount only when the receipt's amount and alias are absent or null. `receipt-only` checks payment identity but ignores its amount. A conflicting amount on the receipt fails either policy, including a conflicting zero. An unknown policy throws a `RangeError`.

The [post-capture kit](conformance/post-capture-v1/README.md) covers 16 original inputs, 16 identity cases and 20 sequences of evidence use. Legacy inputs with no identity fields anywhere retain the v1 contract, which assumes the caller already verified transaction and currency. Supply `expectedTransactionId` to require these fields even if the provider omits them entirely.

## Is this a retry or another use of the same receipt?

Keep a ledger across attempts. Pass the same application operation ID through an ordinary retry. Use a trusted clock and a maximum age chosen by your application. Authenticate every evidence ID and its issue time.

```js
import { createCaptureLedger, decideCapture } from "@minikwave/verification-core";

const ledger = createCaptureLedger();
const capture = {
  expectedTransactionId: "cap-A", expectedAmountMinor: "200",
  receipt: {
    transactionId: "cap-A", amountMinor: "200", currency: "USD",
    evidenceId: "provider:receipt-8", issuedAtMs: 1000,
  },
};
const check = (operationId, nowMs) => decideCapture(capture, "USD", "receipt-only", {
  operationId, nowMs, maxAgeMs: 100, ledger,
});
check("order-1", 1050); // first-use
check("order-1", 1100); // retry, return the saved outcome
check("order-2", 1100); // rejected, duplicateEvidence
check("order-1", 1101); // rejected, staleEvidence
```

Branch on `use` before performing work. Both `first-use` and `retry` have `mayContinue: true`. Only `first-use` can start new work. For `retry`, return or resume the existing operation. A claim records admission and does not prove downstream completion.

### Share a SQLite ledger across processes

Use the runtime table above for the optional `node:sqlite` adapter. Keep one connection per worker and open the same file on local persistent storage. The main import and in-memory ledger still work on Node.js 20+.

```js
import { decideCapture } from "@minikwave/verification-core";
import { openSqliteCaptureLedger } from "@minikwave/verification-core/sqlite";

// Use the authenticated capture from the example above.
const ledger = openSqliteCaptureLedger("./claims.sqlite", { busyTimeoutMs: 5000 });
try {
  const decision = decideCapture(capture, "USD", "receipt-only", {
    operationId: "order-1", nowMs: 1050, maxAgeMs: 100, ledger,
  });
  console.log(decision.use, decision.failedChecks);
} finally {
  ledger.close();
}
```

The first run returns `first-use`. Reopening the same file with the same valid request returns `retry`. Another operation using that receipt gets `duplicateEvidence`. Freshness checks still apply on every attempt. The example uses a fixed clock for reproducibility.

Each claim obtains SQLite's write lock before checking ownership and commits the operation and its evidence IDs together. The file stores operation and evidence IDs and a SHA-256 digest of the request fingerprint. Use one file per trusted scope, or namespace every ID. Data remains until explicitly removed. The synchronous lock wait defaults to 5 seconds. A failed claim yields a `ledger` failure. Opening an unavailable database throws.

### Recover work after a crash

Opt in **before the first claim** with `workMode: "local"` or `"external"`. Use the same mode on every worker for that job. The default continues to track evidence only. A tracked admission writes `processing` and the evidence reservations in the same transaction. A valid retry can safely enter the same runner. Always check the decision first.

| `ledger.getOperation(id)` | Next action |
| --- | --- |
| `null` or `untracked` | No tracked job. Reconcile old claims independently before taking any action. |
| `processing / ready` | Run the original job. Concurrent workers recheck state under the writer lock. |
| `processing / dispatched` | Look up the external result using the original ID. Do not send again. |
| `completed` or `failed` | Return the saved JSON result or failure code. Evidence stays reserved. |

#### Work inside the ledger database

Use a Node.js 24 build with `DatabaseSync.setAuthorizer` (tested on 24.24.0). Create your own application tables in the same file before accepting work. Here `fulfillments` has an `order_id TEXT` column.

```js
const jobs = openSqliteCaptureLedger("./orders.sqlite", { workMode: "local" });
function resume(id) {
  return jobs.runLocal(id, ({ run }) => {
    run("INSERT INTO fulfillments(order_id) VALUES (?)", id);
    return { fulfilled: id };
  });
}
try {
  // On startup, resume previously admitted jobs from trusted application state.
  for (const id of jobs.pendingOperations()) resume(id);

  const operationId = "order-1";
  const decision = decideCapture(capture, "USD", "receipt-only", {
    operationId, nowMs: 1050, maxAgeMs: 100, ledger: jobs,
  });
  if (decision.mayContinue) console.log(resume(operationId));
} finally {
  jobs.close();
}
```

The callback must be synchronous and use only the provided `run` for business writes. Reserve the `capture_` prefix for the ledger. Keep transactions short. A crash before commit rolls back all partial SQL changes. Recovery can enter the callback again, but only one set of changes commits with the result. A thrown application error, missing return or promise rolls back those writes and saves `failed / workFailed`. SQLite faults propagate to the caller. Reopen and check durable state after any storage error.

#### Work at an external provider

Use a separate ledger opened with `workMode: "external"`. Call the same function after a successful admission or for previously admitted IDs on startup. Supply trusted provider adapters.

```js
async function reconcile(id) {
  return externalJobs.runExternal(id, {
    execute: key => provider.submitOnce(key),
    lookup: key => provider.findResult(key),
  });
}
```

Both adapters return `{ operationId, status: "completed", result }`, `{ operationId, status: "failed", code }` for a definitive rejection, or `null` for an unknown or pending outcome. Authenticate replies and match the original operation. Use the stable ID as the provider idempotency key. Disable implicit transport retries unless the provider deduplicates them.

The runner commits the dispatch marker before invoking `execute` and holds no database lock during network I/O. A timeout, thrown error or mismatched ID leaves the operation available for lookup only. Exceptions propagate. A crash between the marker and transmission can leave a job pending indefinitely. Reconcile with the provider and escalate unresolved IDs to an operator. A missing result alone cannot establish whether the provider acted.

The application owns startup scans, scheduling, authorization and the durable mapping from operation IDs to original orders. Never rebuild a job from unverified retry input. Persist only small, non-sensitive JSON results or references. The IDs, outcomes and database backups need the same protection as application data. A restored stale backup can lose deduplication history.

#### Review overdue work

`ledger.overdueOperations(credential)` lists processing jobs by age for the current mode. The default threshold is 15 minutes. Set `reviewAfterMs` to a positive integer on each worker and use the same value in the review host. The optional `clock` returns trusted Unix milliseconds. The timer starts on admission and restarts on a new dispatch reservation. Ordinary retries, lookups and reviews never reset it. The application schedules scans and alerts. Age alone never authorizes a send.

| Observation | Operator action |
| --- | --- |
| Ready | Run the original application job with its existing ID. |
| Dispatched | Look up the authoritative provider record. |
| Completed or failed | Return the stored outcome. Failure is terminal. |
| Pending, unavailable, missing or mismatched | Keep on the queue. Investigate and check again. |
| Confirmed not processed | Preview the record and consider a single same-key redelivery if the original provider contract permits it. |

Enable operator redelivery **on the first dispatch** only for a provider that atomically deduplicates the same operation ID across every attempt for the entire recovery window. Use the same trusted scope, key and immutable application payload. Disable the redelivery adapter if that guarantee expires. A late original and a recovery can reach the provider together. Without provider deduplication the library cannot guarantee one effect. Standard `runExternal` retries always remain lookup-only.

```js
// Use a session-aware ledger (see below). After admission through
// decideCapture both callbacks must return a final
// outcome with operationId, transactionId, currency and amountMinor, or null.
await jobs.runExternal(id, {
  idempotency: "operationId",
  execute: key => provider.submitOnce(key),
  lookup: key => provider.findResult(key),
});

const review = { credential: reviewerToken, attempt: selected.attempt, lookup: adapter.lookup };
const preview = await jobs.reconcileExternal(id, review);
// Show the decision and provider reference. Run the following only after
// the operator explicitly approves this exact negative record.
if (preview.decision === "not-processed" && approvedReference === preview.reference) {
  const { approvalId } = jobs.approveExternal(id, {
    credential: approverToken, attempt: review.attempt, reference: approvedReference,
  });
  await jobs.reconcileExternal(id, {
    ...review, credential: approverToken,
    redeliver: { reference: approvedReference, approvalId, executeOnce: adapter.executeOnce },
  });
}
```

The trusted adapter's `lookup(id, attempt)` must authenticate the provider record. Return `null` when unknown. Otherwise supply an opaque `reference`, `operationId`, `transactionId`, `currency`, string `amountMinor` and one of the following.

- `status: "completed"` with a JSON `result` or `status: "failed"` with a definitive failure `code`.
- `status: "pending"` while the provider is processing.
- `status: "not-processed"` with the specific numeric `attempt` only for authoritative confirmation of non-execution. A timeout, an empty search or HTTP 404 is insufficient. Never copy expected values into an unverified response to make it match.

The ledger compares the provider fields with the original capture using a stored digest. For a redelivery it rechecks the provider, preview reference and attempt, then records a new attempt and audit event together **before** calling `executeOnce(id, attempt, authorizeSend)`. Call `authorizeSend()` immediately before the outbound write, after any asynchronous preparation. The second parameter is for correlation only. Keep one stable idempotency key derived from the original ID across all attempts. A fresh lookup determines the outcome, even if the send times out. Interrupted recoveries return to the queue. A new attempt requires a new negative reference. Competing operators cannot reserve the same attempt twice. An old reply cannot overwrite a newer attempt.

##### Operator access and CLI migration

The trusted host now resolves the identity for every review action. Pass a synchronous `resolveOperator(credential)` to `openSqliteCaptureLedger` or the [loopback review host](examples/review-host.mjs). Return a stable `{ operatorId, role, sessionId }` for an authenticated session in that ledger's scope. Also pass a synchronous `isSessionActive({ operatorId, role, sessionId })` that checks the current directory and returns literal `true` only for a live matching session. Return `null` for unknown, expired or revoked credentials. Missing configuration denies access. Use distinct principals for review and approval.

| Role | Allowed | Denied |
| --- | --- | --- |
| `reviewer` | List, history and provider lookup, including recording confirmed outcomes | Sending or approving a payment |
| `approver` | Approve a specific reviewed attempt and provider reference | Listing, history, check and self-approval |

The [Better Auth example](examples/identity/README.md) uses real email/password sign-in and a separate SQLite identity store. Changing a role invalidates that user's sessions, including when the old role is later restored. A preview lasts five minutes. Approval lasts at most two minutes and requires both original sessions to stay active. A new preview, a replacement approval or a successful reservation invalidates the old approval. A new sign-in cannot inherit it.

```sh
# From the checkout on Node 24.15 or newer
npm ci --prefix examples/identity --ignore-scripts
node examples/identity/verify.mjs           # local synthetic payment provider
node examples/identity/verify.mjs --stripe  # optional, requires STRIPE_SANDBOX_KEY
```

```js
import { startReviewHost } from "./examples/review-host.mjs";
import { openDirectory } from "./examples/identity/directory.mjs";

const directory = await openDirectory({ file: "./auth.sqlite", secret: process.env.BETTER_AUTH_SECRET });
const host = await startReviewHost({
  file: "./orders.sqlite", provider: adapter, reviewAfterMs: 900000,
  resolveOperator: directory.resolveOperator,
  isSessionActive: directory.isSessionActive,
});
```

Upgrade all hosts together. A legacy resolver returning only `{ operatorId, role }` on a ledger without session checks retains the original direct redelivery API. Once a session-aware host opens the file, this version rejects legacy review access to it. Stop older binaries before upgrading. Recheck pre-upgrade previews. Restrict identity and work databases, provider credentials and application methods such as `runExternal` to trusted server code.

The [CLI](examples/reconcile.mjs) now accepts only commands. Remove the old database argument, `REVIEW_OPERATOR` and `REVIEW_ADAPTER`. Each operator uses a separate session with `REVIEW_PORT` and a 32–128 character base64url `REVIEW_TOKEN` supplied securely. The local HTTP example binds only to 127.0.0.1. Use a trusted local environment. For remote use, integrate the library into your authenticated TLS service with per-scope authorization, access logs and rate limits.

```sh
# Reviewer session
node examples/reconcile.mjs list
node examples/reconcile.mjs check order-1 1
node examples/reconcile.mjs history order-1
# Separate approver session after checking the provider confirmation
node examples/reconcile.mjs approve order-1 1 provider-confirmation-42
# Supply the returned approvalId privately as REVIEW_APPROVAL in the same session.
node examples/reconcile.mjs redeliver order-1 1 provider-confirmation-42
```

For an installed copy use `node_modules/@minikwave/verification-core/examples/reconcile.mjs`. Exit codes are 0 for a successful read or completion, 2 for another decision, 3 for forbidden and 1 for other errors. Treat approval output as sensitive. Keep it out of logs and clear `REVIEW_APPROVAL` after use. `reviewHistory(id, credential)` includes the verified actor and role, time, attempt, decision and reference. Use opaque identifiers and protect the local audit database.

Upgrade workers together. Previously dispatched rows have unknown age (`null`) and appear immediately. Rows without a binding require manual investigation or a fresh, valid retry matching the entire original fingerprint before the new comparison can run. Expired evidence still fails. Earlier dispatches cannot acquire a retroactive redelivery guarantee.

Run `node --test test/sqlite.test.js test/recovery.test.js test/reconciliation.test.js` on a supported Node.js 24 checkout. The tests race workers, kill HTTP servers at seven checkpoints per policy and exercise the operator CLI against an independent loopback provider. The [evidence-use contract](conformance/post-capture-v1/README.md#evidence-use-and-retries) covers the underlying checks.

### Refunds after a lost response or worker crash

[Review a restored payment and result](examples/provider-recovery/README.md) with 24 portable cases under both policies. This opt-in profile checks provider and merchant identity, conflicting amounts and a separately trusted checkpoint. It never authorizes a new debit.

[Audit a refund snapshot offline](examples/refund-readback/README.md) under both policies. Bind refunds to a provider and transaction, reconcile the charge total, and replay approvals without sending requests.

[Rebuild multiple partial refunds](examples/stripe-refunds/PARTIALS.md) using an external PostgreSQL registry. Run the offline SQLite rollback fixture from the installed package with `node node_modules/@minikwave/verification-core/examples/stripe-refunds/partial-test.mjs`. The Stripe sandbox driver is repository-only.

[Run the recovery drill](examples/stripe-refunds/README.md) with an offline fixture or an opt-in Stripe sandbox. The drill checks full and equal partial refunds against the charge, paginated history, individual refunds and SQLite postings. Only the offline drill runs in the default suite.

### Late refund failures and durable reviews

Use [openSqliteRefundWatch](examples/stripe-refunds/WATCH.md) from the SQLite entry point for a new refund workflow. It reserves before sending, keeps successful refunds in the scan set, records a compensating entry for a verified late failure and retains an owned review for unresolved money. The [Railway drill](examples/stripe-refunds/volume.mjs) reopens the same volume on separate deployments. The thresholds, approval boundary and test-only scope are documented in the guide.

### Restore and review an alternative payout

[Restore an independent snapshot and test the approval boundary](examples/stripe-refunds/RESTORE.md). The SQLite entry point exports `openSqlitePayoutReview`. It accepts only an assigned, verified failure. Two independent operators must participate. A separate, durable claim is required for one instruction. No money is sent. The case stays open until matching evidence of a completed payment arrives.

### Optional Stripe sandbox verification

The [sandbox-only adapter](examples/stripe-sandbox.mjs) and [integration test](examples/stripe-recovery.mjs) use Stripe's [test PaymentMethod](https://docs.stripe.com/testing) and [separate authorization and capture](https://docs.stripe.com/payments/place-a-hold-on-a-payment-method). The integration test is opt-in. No external key or payment request is needed by the default suite or CI.

Supply `STRIPE_SANDBOX_KEY` from a private [Stripe sandbox](https://docs.stripe.com/sandboxes) through a secure environment. Run `node examples/stripe-recovery.mjs` on Node.js 24. Each fresh run creates two synthetic USD 2.00 PaymentIntents, kills workers before and after capture, and compares the restarted ledger against both PaymentIntents and their charges. The queue clock simulates a 20-minute delay. Keep the resulting JSON private because it contains test object and request IDs.

Only a matching test authorization with a full capturable balance, an uncaptured charge and zero received and captured amounts can prove non-capture on the first attempt. The adapter checks the authorization expiry and limits new capture to the first 23 hours, inside Stripe's [API v1 idempotency window](https://docs.stripe.com/api/idempotent_requests). It uses the same capture key and amount across attempts. It reserves authorization evidence separately and checks the receipt only after capture. Unknown state, a second uncertain attempt or expired authorization requires investigation. The example rejects live keys, uses a fixed endpoint and never reads a real card number. It is intentionally limited to this synthetic flow.

## Evidence and trust boundaries

`evidenceCheck` requires a separate caller-provided evidence entry. `exactAmountCheck` compares canonical integer minor-unit strings and currency identifiers; no floating-point money conversion. Missing evidence fails closed. Caller-provided validators must be trusted, synchronous code; only literal true passes. Do not accept a tool's self-reported receipt as authenticated evidence. The caller must independently authenticate provider data and bind it to the operation. This library checks declared conditions, not factual truth, authorization, or cryptographic authenticity. The pure checks perform no network I/O. The SQLite adapter calls the trusted handlers supplied by the application. The optional Stripe example sends test requests only.

Examples are synthetic and provider-neutral. OpenAI Agents SDK, Claude Agent SDK and MCP adapters are planned; no official partnership or external adoption is claimed. The tagged archive can be installed independently of npm registry access. See ROADMAP.md and SECURITY.md.

## Development

Railway runs [the verification suite](scripts/check.sh) during the [Docker build](Dockerfile.railway). It tests the checkout, installs a packed copy offline, compares both evidence policies against the TypeScript reference, then signs users into Better Auth with a synthetic payment provider. The final image prints the passing commit and exits. This job needs no public domain, payment credentials, persistent database or GitHub Actions. The separate Stripe sandbox command remains opt-in.

To reproduce the Railway build with Docker, run `docker build --no-cache --progress=plain -f Dockerfile.railway .` from the checkout root.

`npm run build` performs a JavaScript syntax check; `npm test` runs Node's built-in test runner. TypeScript declarations are provided for consumers. Contributions welcome. Maintainer: Minik Kim / Blockwave Labs.

MIT license.

## Inspect an adapter run in the browser

[Export an audited matrix](exchange/ADAPTER.md#open-the-104-decisions-in-receipt-lab) or run `node scripts/railway-proof.mjs matrix reference.json` from a trusted checkout. [Receipt Lab](https://receipt-lab-production.up.railway.app/compare.html) replays both policies and identifies which attempt differs. All 52 cases use synthetic inputs. The Railway template prints the reference data digest as MATRIX_SHA256.
