# Verification Core

**Check what an agent received before it moves on.**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE) [![Release: v0.2.0](https://img.shields.io/github/v/release/minikwave/verification-core?label=release)](https://github.com/minikwave/verification-core/releases/latest)

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/deploy/verification-core)

A small, dependency-free, deterministic JavaScript library with TypeScript declarations for checking agent tool results before allowing the next action. Adapted from the verification concepts used in an independent TypeScript agent verification design. This is a new independent, early-stage implementation, not a copy of the full internal runtime.

> **For non-developers**  
> This library helps decide whether an agent should continue after receiving a result.  
> It does not send payments. This only checks evidence.

> **Scope**  
> This library is independent of any payment or agent runtime core.  
> Payment execution and receipts are handled by the payment layer. The verification decision (PASSED / FAILED / NEEDS_ATTENTION) is handled by the agent layer.  
> Evidence is treated as public refs only. Amount is always a string.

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

[Reproduce both policies on Railway](docs/railway.md) in a private one-off service and compare the synthetic result with your own checkout. [Deploy the Railway template](https://railway.com/deploy/verification-core) before deploying. Railway usage may incur charges.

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
- REVIEW: execution or required evidence could not be established, or a check returned neither `true` nor `false`.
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

**Only pass records the caller verified against a pinned key.** A valid signature alone is not enough: a record that verifies under a key supplied by the signer, or one whose key could not be pinned to a trust anchor, has not been established. Pass `receipt: null` for it instead. verification-core does not verify signatures, keys or revocation lists.

`decideCapture` from the main entry has two outcomes: `mayContinue: true`, or `mayContinue: false` with the failing checks. It does **not** return REVIEW. A missing receipt, a missing amount and a contradicting amount all stop the capture with the same `failedChecks`. When you need to tell "hold and re-evaluate" apart from "refuse", use the three-state entry below.

### Hold or refuse? The `verdict` entry

```js
import { createCaptureLedger, decideCapture } from "@minikwave/verification-core/verdict";
```

This entry returns the same `mayContinue`, `failedChecks` and `use` as the main entry for every v1 input (the 104 post-capture-v1 evaluations are checked in `test/nti-verdict.test.mjs`), and adds:

- `verdict`: `PASS` (continue), `BLOCK` (a supplied record contradicts the request: a different amount, transaction, currency or destination, a non-object receipt, an issue time after the evaluation time, a revoked record, reused evidence or a conflicting retry) or `REVIEW` (evidence missing or not established: no receipt, no amount, a missing field, stale evidence, no use context, a ledger error). `mayContinue` is `true` only for `PASS`.
- `evaluatedAtMs` and `maxAgeMs`: the policy clock (`nowMs`) and maximum age that were used, so the decision can be recomputed later.
- Optional `expectedDestinationRef` on the input: the payout destination bound by the trusted approval. Every supplied record must carry the same `destinationRef`; a different one is `BLOCK` with `failedChecks: ["destination"]`, a record without one is `REVIEW`. Passing the key with `null` means the approval did not bind a destination, which is also `REVIEW`. Leaving the key out keeps the v1 behaviour and does not read `destinationRef`. A bound destination is part of the retry identity.
- Optional `revokedAtMs` on a record: at or before `nowMs` is `BLOCK` with `failedChecks: ["revoked"]`. Without a valid `nowMs` it is `REVIEW`.

**Re-evaluating a held item.** A REVIEW decision does not claim the ledger. Once the evidence is established (a pinned key, a fresh record), call `decideCapture` again with the **same `operationId`**. Reusing the operation ID keeps the retry identity; a new operation ID for the same evidence ID after a successful claim is `duplicateEvidence`. A decision changed after a successful claim (a different destination or evidence) under the same operation ID is `retryConflict`: that is new work, so give it a new operation ID.

The [hold-vs-block kit](conformance/hold-vs-block-v1/README.md) maps the eight Neutral Trust Infrastructure `uibc-eight` cases and five payout-destination-change cases onto this entry.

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
| Confirmed not processed | Preview the record and consider a single same-key redelivery if the original provider contract allows it. |
