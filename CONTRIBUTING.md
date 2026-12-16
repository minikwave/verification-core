# Contributing

Open an issue describing the use case or bug. Use synthetic data and add regression tests. Run npm run build, npm run lint and npm test. Keep the core dependency-free and provider-neutral; avoid new side effects. By contributing, you agree that your contribution may be distributed under the project's MIT license. Do not contribute code or data you lack rights to publish.

## First contribution

For a focused start, run `node --test test/case-file.test.mjs test/case-cli.test.mjs` from the project root. The [checker guide](docs/case-file.md) includes an offline installation in a separate consumer directory. Compare its output against the source and make one altered copy fail. Preserve the LF ending in the bundled example. Include the revision, test command and failure code in the PR. Keep actual receipt data private.

[Pick a task](https://github.com/minikwave/verification-core/issues/8) and name the case ID and policy you want to cover. Read the [adapter contract](conformance/post-capture-v1/README.md). A small fixture or adapter with a reproducible discrepancy is useful on its own.

In the PR, include your runtime version, the failing and passing commands, and a report generated with `--report`. Review every attachment before sharing. Keep inputs, credentials and logs out of the issue. Use [private reporting](SECURITY.md) for vulnerabilities.

Maintainers run `sh scripts/check.sh` in the Railway build. Both policies must agree between the installed package and reference. Fixture changes must explain which behavior changed and update counts in the check script.

## Replay with Python only

From the project root on Python 3.8+ run the following twice, once per policy.

```sh
kit=conformance/post-capture-v1
for policy in receipt-or-payment receipt-only; do
  python3 "$kit/check.py" --suite all --policy "$policy" --report "$policy.json" -- python3 "$kit/adapter.py"
done
```

The example uses trusted synthetic USD input and an in-memory ledger scoped to one request.
It cannot authenticate receipts or coordinate processes. A retry reuses a previous outcome.
Try changing only the last evidence ID of a rejected attempt and check that no IDs were reserved.
Share the Python version and a new report with the fixture and runner digests. Use a clean output directory for another run.

The Railway check builds a local 0.1.0 candidate with Node 24, Python and TypeScript 5.9.3.
It checks the archive against `test/pack-list.txt`, prints its SHA-256, type-checks a separate ESM
consumer and executes its SQLite retry path. Review any file-list changes before updating the list.
For the SQLite suite use a Node build with `DatabaseSync.prototype.setAuthorizer`. The base engine
range alone does not guarantee SQLite support. This check never publishes an archive.

## Review a contributor report offline

Use the same pinned commit and byte-identical kit files on both machines. Generate your own
passing control using the Python commands above. Ask the contributor to run their own adapter
with `--suite all`. Only a synthetic JSON report and a short note with the revision and runtime
are needed. Do not execute unreviewed adapter code.

```sh
python3 conformance/post-capture-v1/compare_reports.py --policy receipt-only receipt-only.json contributor.json
```

Repeat for receipt-or-payment with that policy's files. Exit 0 means both reports are complete and
passing. Exit 1 lists mismatching fixture IDs and fixed error codes. Exit 2 means the control failed
or a report, digest or policy is incompatible. Regenerate partial reports. The checker handles
strict v1 reports up to 128 KiB. It checks consistency with the local runner and fixture bytes.
It cannot prove who ran an adapter, authenticate an execution or rule out a fabricated report.

## First adapter contribution

Choose a runtime you already use. Follow the [two-policy instructions](conformance/post-capture-v1/README.md) and run all three suites. Include the runtime version, the fixture revision and two sanitized reports with your change. For a regression, isolate one synthetic case and add a failing test before the fix. Maintainers can run `review_pair.py` against the two reports without running an unfamiliar adapter. Do not attach credentials, transaction data or provider logs.

### Isolate a failing decision

Use `replay_case.py --policy receipt-only --case payment-fallback -- <trusted-adapter>` from the conformance directory, or select the first failure using `--from-report`. The regression in `test/replay_case.py` covers a receipt-only implementation accidentally accepting a separate payment record. Include the case ID, policy, runtime and revision in a bug report. A one-case pass is diagnostic only.

### Bring your own executable

From the source checkout, run `python3 -I -B examples/check_adapter.py --output run-01 -- ./my-adapter`.
This runs all 52 cases under both policies and writes two reports plus a summary.
Use a trusted executable in an isolated environment with synthetic data.
The [Go walkthrough](examples/go-adapter/README.md) includes a deliberately
misconfigured integration, single-case replay and an offline reviewer command.
The source-only tools add no runtime dependency to the Node package.
