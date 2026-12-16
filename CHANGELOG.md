# Changelog

## 0.2.0

- Run `verification-case` on an unmodified synthetic Receipt Lab export. Use `--json` in a build or test harness. Exit 0 confirms that both decisions were reproduced, including a decision to stop.
- Import the typed `@minikwave/verification-core/case` entry point. A small public example and its guide ship in the package.
- Exercise the installed command and reject changed, oversized and incomplete examples. The original v0.1.0 archive stays pinned in earlier integration examples.

## 0.1.0

First tagged distribution of the MIT library. Checks are deterministic. The host authenticates evidence, validates currency and transaction expectations, controls access, and chooses what to do with a decision.

- Replay 52 synthetic scenarios under two capture policies. Compare complete reports from a source tree and an installed archive.
- Track first use, retries, conflicts, stale evidence and fixed-amount adjustments. Keep recovery, manual review and SQLite APIs in the optional SQLite entry point.
- Own refund validation and rollback in the same transaction on Node 22.14. Use a materialized scan on that runtime and keep local SQL handlers disabled without the native SQLite authorizer.
- Exercise backup, quarantine and filtered compatibility tests on Node 22.14 alongside the Node 24 suite. Installed-package tests use offline fixtures only.

The ground truth is the tagged source and release checksums. No hosted payment service or external approval is part of this package.
