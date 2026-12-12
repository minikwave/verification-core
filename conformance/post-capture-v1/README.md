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

## Choose a suite

The default `--suite original` replays the original 16 cases. `--suite binding` adds a separate set of 16 cases including wrong IDs and currencies on receipts, fallback payments and extra payments. Three cases pass with supplemental amounts enabled and two pass under receipt-only. `--suite all` runs both and reports each separately. A failure in either suite makes the command fail.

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

For other runners, read `cases.json` and `binding-cases.json` as separate corpora. For each ID, use the result from `policy-overrides.json` under the selected policy when present, or the original `expected` otherwise. The order of failed checks is immaterial. All examples are synthetic USD captures.
