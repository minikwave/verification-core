# Verification Core

**Don't confuse tool invocation with a verified outcome.**

A small, dependency-free, deterministic JavaScript library with TypeScript declarations for checking agent tool results before allowing the next action. Adapted from the verification concepts used in Blockwave Labs' SoftAgent TypeScript project. This is a new independent, early-stage implementation, not a copy of the full internal runtime.

## Quickstart (Node.js 20+)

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

Use Node.js 24 with the built-in `node:sqlite` module for the optional SQLite adapter. Keep one connection per worker and open the same file on local persistent storage. The main import and in-memory ledger still work on Node.js 20+.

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

Run `node --test test/sqlite.test.js test/recovery.test.js` on a supported Node.js 24 checkout. The tests race separate workers and kill HTTP servers at seven checkpoints per policy. The [evidence-use contract](conformance/post-capture-v1/README.md#evidence-use-and-retries) covers the underlying checks.

## Evidence and trust boundaries

`evidenceCheck` requires a separate caller-provided evidence entry. `exactAmountCheck` compares canonical integer minor-unit strings and currency identifiers; no floating-point money conversion. Missing evidence fails closed. Caller-provided validators must be trusted, synchronous code; only literal true passes. Do not accept a tool's self-reported receipt as authenticated evidence. The caller must independently authenticate provider data and bind it to the operation. This library checks declared conditions, not factual truth, authorization, or cryptographic authenticity. It does not execute payments or network requests.

Examples are synthetic and provider-neutral. OpenAI Agents SDK, Claude Agent SDK and MCP adapters are planned; no official partnership or external adoption is claimed. The package is not yet published on npm. See ROADMAP.md and SECURITY.md.

## Development

`npm run build` performs a JavaScript syntax check; `npm test` runs Node's built-in test runner. TypeScript declarations are provided for consumers. Contributions welcome. Maintainer: Minik Kim / Blockwave Labs.

MIT license.
