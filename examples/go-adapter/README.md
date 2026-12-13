# A Go tool against both capture policies

This source-only example uses Go's standard library. The offline harness needs Python 3.8+
and the repository's conformance folder. Use a trusted checkout on a machine without
production credentials. Each case starts a process with the caller's environment.
The examples exercise synthetic post-capture decisions only. They have no provider access,
signature checks, persistent ledger, or authority to move money.

## First run

From the repository root with Go 1.22 or newer, run the following. On Windows
use `python` and `.\\capture-adapter.exe` for the command and executable path.
The explicit filenames avoid module downloads.

```sh
go test examples/go-adapter/main.go examples/go-adapter/main_test.go
go build -trimpath -o capture-adapter.exe examples/go-adapter/main.go
python3 -I -B examples/check_adapter.py --output run-01 -- ./capture-adapter.exe
python3 -B conformance/post-capture-v1/review_pair.py run-01/receipt-only.json run-01/receipt-or-payment.json
```

Use a fresh directory name on each run. Expect 52/52 for each policy. The
output directory holds two full reports and a pair.json summary. Exit 0 means
both matched. Exit 1 indicates at least one failing case and exit 2 indicates
a setup or reporting error. No output is overwritten. Treat incomplete runs as invalid.

## Connect your own command

Replace the executable after `--` with a trusted program and any fixed arguments.
It must read one JSON document on stdin and emit one decision on stdout. The runner sets
`VERIFICATION_CORE_CAPTURE_POLICY` to `receipt-only` or `receipt-or-payment`. Choose
the policy explicitly in your integration. Only the second permits a missing amount
to be supplied by a separate payment. A receipt is required in either case.
[Read the wire contract](../../conformance/post-capture-v1/README.md) before mapping fields.

The Go process never reads a fixture ID. Minor units remain strings throughout.
An attempts array shares a single in-memory ledger, validating the entire claim
before reserving any evidence. A normal retry returns the previous decision.
Only first-use can authorize a new operation in the stateful profile.

## Diagnose a failure

```sh
python3 -I -B test/go_adapter.py ./capture-adapter.exe
python3 -I -B conformance/post-capture-v1/replay_case.py --policy receipt-only --case payment-fallback -- ./capture-adapter.exe
```

The regression deliberately forces the supplemental policy. Strict checks fall
to 45/52 while supplemental checks still pass 52/52. It replays the first failure
from the report and the payment-fallback case before and after correcting the policy.
For your own failures, replace `--case payment-fallback` with
`--from-report run-01/receipt-only.json` and keep the adapter command explicit.

Share only the two synthetic reports, tool revision, runtime versions and the
smallest failing case ID. The offline reviewer checks the reports against local
fixture hashes. Establish independent reproduction in a separate trusted environment.
