# Fixed-price post-capture conformance v1

These checks apply after a successful fixed-price capture. Authenticate the evidence first. Supply the expected ID, amount, and currency from the operation being checked. Settlement, actual transfer of funds, refunds and authorization require separate evidence.

## Check transaction and currency

Use `decideCapture(input, currency, policy)` from the package or `verifyCapture(input, policy, currency)` in the standalone reference. The reference defaults to USD for the fixtures. The trusted caller sets `input.expectedTransactionId` and `input.expectedAmountMinor`.

Each supplied receipt and payment must name the exact expected `transactionId` and `currency`. This includes supplemental records whose amounts are unused. IDs must be nonblank strings and comparisons are case-sensitive. The expected currency follows the package's uppercase currency format. Each failed field appears once. A valid amount on a different transaction fails `transactionId`, a wrong currency fails `currency`, and both failures can occur together.

Supplying an expected transaction ID or any record identity field activates the checks. Partial identity data therefore fails closed. Original v1 inputs omit all identity fields and still assume that the caller has independently bound the records.

## Choose an evidence policy

Both policies require a receipt. Read `receipt.amountMinor` first, then `receipt.capturedAmountMinor` if the primary field is missing or null. A conflicting amount fails even when a lower-priority field matches. Amounts are canonical nonnegative integer strings in minor units, including `"0"`. Keep them as strings through the comparison.

- **receipt-or-payment** preserves the v1 default. If neither receipt field supplies an amount, use `payment.amountMinor`.
- **receipt-only** ignores `payment.amountMinor`. A receipt with no amount fails the amount check.

| Input, expecting 200 cents | receipt-or-payment | receipt-only |
| --- | --- | --- |
| Receipt with no amount, matching payment | Allow | Hold for amount |
| Missing receipt, matching payment | Hold for receipt | Hold for amount and receipt |
| Missing receipt and payment | Hold for amount and receipt | Hold for amount and receipt |
| Receipt says 201 cents, payment says 200 | Hold for amount | Hold for amount |

The result is `{ mayContinue, failedChecks }`. Report every failed check once. The first two rows above are the only two expected results that differ across the original 16 inputs. Only the first changes whether processing may continue. The default allows six cases and holds ten. The receipt-only policy allows five and holds eleven.

## Evidence use and retries

Provide a trusted fourth argument `{ operationId, nowMs, maxAgeMs, ledger }` to the package or reference. Each authenticated receipt and optional payment must include a distinct nonblank `evidenceId`, a nonnegative integer `issuedAtMs`, transaction ID and currency. Scope IDs by issuer and tenant. Current time and issue time are Unix milliseconds. All times and durations must be safe integers. The example's 100 ms window is synthetic.

- Passing the context or either use field activates these checks. Missing context fails with `useContext`. Inputs that have none of these fields keep their original response shape and rely on caller-managed replay handling.
- Check all supplied records under either policy. Accept ages from zero through `maxAgeMs` inclusive. An older record fails `staleEvidence`, a future timestamp fails `futureEvidence`, and malformed or missing issue times fail `issuedAtMs`. Missing or repeated IDs in one attempt fail `evidenceId`.
- A failed check stops before claiming any evidence. This gives expiry priority even if a prior operation already used the record. Successful retries never extend the window.
- A fresh claim returns `use: "first-use"`. An identical request under the same operation ID returns `use: "retry"`. Both permit continuation. For a retry, reuse the existing outcome or follow its pending state. A changed request under an existing operation key fails `retryConflict`. Another operation claiming any previously used ID fails `duplicateEvidence`. Rejections return `use: "rejected"` and `mayContinue: false`.

The built-in `createCaptureLedger()` stores claims in memory. Preserve one instance per trusted scope and retain claims for the entire retry and freshness horizon. For local persistence, use `openSqliteCaptureLedger(filename)` from `@minikwave/verification-core/sqlite` on Node.js 24. Each worker opens the same file and closes its own connection on shutdown. The `busyTimeoutMs` option bounds the synchronous lock wait. A custom storage adapter implements synchronous `ledger.claim({ operationId, evidenceIds, fingerprint })`. Atomically check ownership of every evidence ID, compare the operation's fingerprint if present, then reserve all IDs and the operation together on first use. Return `duplicateEvidence`, `retryConflict`, `retry` or `first-use` respectively. A thrown error or unknown status fails with `ledger`. The fingerprint includes transaction, currency, expected amount, policy, ordered evidence IDs and issue times, and the checked amount fields. Evaluation time is excluded. The optional SQLite work modes coordinate admission and recovery in the same file. See [crash recovery](../../README.md#recover-work-after-a-crash) for their guarantees and limits. Claim-only adapters leave result storage and resumption to the application.

## Choose a suite

The default `--suite original` replays the original 16 cases. `--suite binding` adds a separate set of 16 cases including wrong IDs and currencies on receipts, fallback payments and extra payments. Three cases pass with supplemental amounts enabled and two pass under receipt-only. `--suite reuse` runs 20 scenarios containing 43 attempts. `--suite all` runs all three suites and fails on any mismatch.

## Run the package or the TypeScript reference

From the repository root with Python 3.8+ and Node.js 20+:

```sh
python conformance/post-capture-v1/check.py --suite all -- node examples/post-capture.mjs
python conformance/post-capture-v1/check.py --suite all --policy receipt-only -- node examples/post-capture.mjs
```

The independent TypeScript reference runs with Node.js 22.6+ using built-in type stripping:

```sh
python conformance/post-capture-v1/check.py --suite all --policy receipt-or-payment -- node --experimental-strip-types conformance/post-capture-v1/reference-cli.mjs
python conformance/post-capture-v1/check.py --suite all --policy receipt-only -- node --experimental-strip-types conformance/post-capture-v1/reference-cli.mjs
```

## Run from an installed package

Copy the installed `conformance/post-capture-v1` folder outside `node_modules` before running the TypeScript reference. Node's built-in type stripping requires that location. The JavaScript adapter can run directly from the installation. Start from the consuming project's root with a fresh destination folder:

```sh
node -e "require('node:fs').cpSync('node_modules/@minikwave/verification-core/conformance/post-capture-v1', 'capture-kit', {recursive:true, force:false, errorOnExist:true})"
python capture-kit/check.py --suite all --policy receipt-only -- node node_modules/@minikwave/verification-core/examples/post-capture.mjs
python capture-kit/check.py --suite all --policy receipt-only -- node --experimental-strip-types capture-kit/reference-cli.mjs
```

## Test a different tool

```sh
python conformance/post-capture-v1/check.py --suite all --policy receipt-only -- python tests/my_capture_adapter.py
```

The runner starts the adapter once per case with `VERIFICATION_CORE_CAPTURE_POLICY` set to the selected policy. It sends only the input object to standard input. Select the policy in trusted configuration and pass it to your tool separately from the evidence. A tool with a fixed policy can ignore the environment variable and run against that policy's expectations. Write one JSON decision to standard output and diagnostics to standard error. A mismatch, invalid response, process error or timeout exits the runner with status 1. An invalid policy exits with status 2.

The reuse protocol sends one object with an ordered `attempts` array per scenario. Create a fresh ledger at the start of the scenario and share it between its attempts. Return an `attempts` array of decisions in order. Each must include `use`, `mayContinue` and `failedChecks`.

For other runners, read `cases.json`, `binding-cases.json` and `reuse-cases.json` as separate corpora. For each ID, use the result from `policy-overrides.json` under the selected policy when present, or the original `expected` otherwise. The order of failed checks is immaterial. All examples are synthetic USD captures.

## Share a reproducible result

From the repository root, use Python 3.8+ and Node 24. Pick new filenames for subsequent runs.

```sh
python3 conformance/post-capture-v1/check.py --suite all --policy receipt-only --report strict.json -- node examples/post-capture.mjs
python3 conformance/post-capture-v1/check.py --suite all --policy receipt-or-payment --report supplemental.json -- node examples/post-capture.mjs
```

Replace the adapter following `--` with a trusted local executable. The command runs once per case with the caller's environment. Use an isolated environment with synthetic data. Each report contains the selected policy, runner and fixture hashes, counts and case IDs. Status values are `pass`, `mismatch`, `invalid_response`, `adapter_error` and `timeout`. Decisions, adapter arguments, logs and environment variables are excluded. The runner returns 0 on agreement, 1 for case failures, and 2 for usage or output path errors. Existing files are never replaced.

## Reviewing both policies without running contributor code

From a trusted checkout or installed archive, use the standard library to check two reports from the same fixture revision. Pass receipt-only first.

```sh
python3 -I -B conformance/post-capture-v1/review_pair.py strict.json supplemental.json
```

Exit 0 means both complete reports declare all cases passing. Exit 1 gives the failing policy, profile, case ID and category in JSON. Exit 2 rejects missing, malformed, reordered or incompatible inputs without a partial success report. The command does not load the contributor's adapter. It validates report consistency against the local runner and fixture digests. A report alone cannot establish who produced it or whether the adapter ran. Independently rerun trusted code before relying on the results.

## Replaying one failure

Use a trusted local adapter and synthetic fixtures. The report can select a case. It cannot supply an executable or replace the local fixture input. Adapter processes inherit the caller's environment, so use an isolated environment without credentials. To inspect reports without launching an adapter, use `review_pair.py` instead.

```sh
kit=conformance/post-capture-v1
python3 -B "$kit/replay_case.py" --policy receipt-only --case payment-fallback -- python3 "$kit/adapter.py"
python3 -B "$kit/replay_case.py" --policy receipt-only --from-report failing-strict.json -- python3 "$kit/adapter.py"
```

The second command picks the first failure in local suite order after validating the entire report. You can also pass an ID from a later failure with `--case`. A reuse case keeps its full sequence of attempts in one invocation. Exit 0 means this one case passed, 1 means it failed and 2 means no suitable case could be selected or prepared. A clean report has no failure to replay. No partial conformance report is written.

For a regression example, see `test/replay_case.py`. It demonstrates a permissive fallback under the stricter policy and rechecks the same case with the correct policy. Rerun both complete policies before submitting a change.
