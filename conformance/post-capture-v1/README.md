# Fixed-price post-capture conformance v1

Use these synthetic cases to check the decision your tool makes after a capture. No account, API key, package installation or network request is needed. The vectors cover the receipt and amount checks for one successful operation with a fixed expected price in one currency. A passing decision applies only to these two checks. The caller authenticates the evidence, binds it to the operation, and validates the currency before invoking this profile. Settlement finality, currency conversion, pending states, delivery, refunds and authorization require separate checks.

## Try the reference

Run from this directory with Python 3.8+ and Node.js 22.6+:

```sh
python check.py -- node --experimental-strip-types reference-cli.mjs
```

## Run your own implementation in CI

From the repository root, run the following with the path to your adapter:

```sh
python conformance/post-capture-v1/check.py -- python tests/my_capture_adapter.py
```

The runner launches the command once per case. Read one JSON object from standard input, call your tool's decision function, and print one JSON object to standard output. Return a boolean `mayContinue` and an array `failedChecks` with each failed check ID once. Order does not matter. Write diagnostics to standard error. The runner sends only the input and exits with status 1 for a wrong decision, a crashed adapter, or a timeout. Other languages can read `cases.json` directly.

## Evidence contract

- `expectedAmountMinor` is required. Amounts are canonical nonnegative integer strings in minor units, including `"0"`. Keep them as strings to preserve large amounts. V1 inputs have already been validated and use the same currency (USD in these fixtures).
- The `receipt` object denotes a separately obtained receipt. Its absence fails the `receipt` check even if a payment record contains the correct amount.
- Read the first non-null value from `receipt.amountMinor`, `receipt.capturedAmountMinor`, then `payment.amountMinor`. A present contradictory amount fails the check, even if a lower-priority field agrees.
- Missing, null-only or unequal evidence fails the `amount` check. Return all failed checks. Continue only when both pass.

For example, `{"expectedAmountMinor":"200","receipt":{}}` produces `{"mayContinue":false,"failedChecks":["amount"]}`. If the captured amount is unknown, resolve it with the provider before taking another paid action.
