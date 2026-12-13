# Backup, restore and review of an alternative payout

The host decides whether another payment is lawful and appropriate. This module emits at most one instruction per durable, externally registered refund key under the contract below. It does not transfer money, contact a provider or establish the identity of a recipient. Use the SQLite refund watch first. Keep one merchant per file.

## Admission before any worker starts

Run `verifyRefundSnapshot(filename)` from the SQLite export on the isolated image. A return value of `true` only establishes internal consistency. Quarantine the entire file on **any** failure. Keep the source, independent digest and external records. Alert outside this database. Never automatically trim, offset, reverse or replay the excess. Do not open a new empty file in place of a rejected restore.

The backup example checks the temporary copy before publishing a destination. Opening the watch or payout review checks the ledger before schema writes. Both check again within write transactions. Inconsistent evidence throws `ERR_REFUND_QUARANTINED` even for an existing handle receiving a duplicate. Admission groups postings by operation and order in integer minor units. Only a recorded failure with matching offsetting entries cancels an earlier successful refund. Confirmed alternate settlements consume the balance. Pending commitments must fit too. These scans scale with ledger size. Stop all processes before replacing a database file.

Run `node examples/stripe-refunds/quarantine-drill.mjs` for synthetic restores. The drill edits only its own temporary fixtures.

## Recover a missed failure without touching the quarantined original

Stop every writer. Use a private, frozen, standalone SQLite file without sidecars. Keep an independently retained digest and compare it before inspection. `planRefundRecovery(file, host)` is deliberately limited to one overpaid order with a complete list of formerly successful postings and one independently confirmed delayed failure. Unknown or conflicting records, alternate payout requests on that order and an inconsistent proposed balance stay blocked. Never infer a failure from the amount of the excess.

The host supplies the merchant and external approval epoch. Its synchronous `readVerifiedStatement()` adapter must return a trusted, authenticated, current full provider statement, including all pages of refunds and the independently checked net. Never take that object from a browser. The module checks identifiers, currency, amounts, freshness and the exact set of refund IDs. Review the proposed transition including the full failure amount and remaining net. Do not substitute an adjustment equal to the excess.

Use two separate live people and sessions for the reviewer and approver. Bind both grants to the exact plan digest. The host resolves `liveApproval(role,digest)` from current authorization records. Approval and observation ages must be under five minutes. Recheck authority at the external reservation boundary. `releaseRefundCopy(file, target, digest, host)` stages and validates a separate candidate in a private offline directory. The external `claimOnce` must atomically persist the stable key, binding and operator audit outside the restored volume. Only the first claim returns `first`. Return `resume` solely for an interrupted, unpublished reservation with the identical binding, after proving that no previous candidate has been used. Otherwise return `blocked`. Never release a reservation to retry. Mark delivery in the external registry after publication. Resolve uncertain handoffs manually. Retain the registry through future restores.

Only the candidate receives an explicit reversal and an open case. Inspect it and reconcile newer provider activity separately before activating a worker. No live database is switched. This procedure never sends a refund or a payout.

Run `node examples/stripe-refunds/recover-copy.mjs` for a synthetic host and a separate local registry. Run `node examples/stripe-refunds/scan-check.mjs` to check invalidation across two connections. A watch can reuse validation while its own total change count and the connection's [SQLite data version](https://www.sqlite.org/pragma.html#pragma_data_version) are identical under the writer lock. A local write, peer commit, rollback or reopen requires fresh checks. This optimization does not support changing files underneath an open connection.

## Restore procedure

1. Pause dispatchers, payment workers and automatic retries. Keep read access to the outside provider and release registry. Do not back up temporary credentials. Record the volume, service, last provider observation, open cases and an independent digest.
2. Back up the intended volume with the platform. For the Railway synthetic fixture only, run `node examples/stripe-refunds/restore-probe.mjs --mark` after backup completion. It writes a single exclusive marker next to the test file. Select `--probe` for subsequent checks. Both use the Stripe recovery image, require the /data mount and start as root only to drop privileges. Never point the fixture at a production ledger.
3. Inspect the staged restore. Limit it to creation of a new volume and switching the intended service mount. Keep the original volume detached. Probe the restored volume read-only. Verify the marker is absent, the experiment and historical digest match, the original volume is retained and SQLite integrity checks pass. A post-backup record can be missing even if SQLite is healthy.
4. Change the host-controlled approval epoch outside the restored data. Require fresh approval. Check all newer provider activity, alternative payouts, uncertain sends and independent registry records. Reconstruct post-backup events and reconcile them before enabling dispatch. A clean snapshot alone cannot prove current balances.

For a portable application backup, run these commands on Node 24.22 or newer with private paths and fresh destinations. The second command takes the exact digest retained separately after the first one.

```sh
node examples/stripe-refunds/snapshot.mjs backup /data/watch.sqlite /private/watch.backup
node examples/stripe-refunds/snapshot.mjs restore /private/watch.backup /private/restored.sqlite "$TRUSTED_SHA256"
node examples/stripe-refunds/approval-drill.mjs
```

The utility uses the SQLite online backup API, checks database integrity, publishes by exclusive hard link within the target directory, and refuses overwrites, changed hashes and unexpected sidecars. Protect and encrypt backups at rest and keep a copy away from the source volume. Restore creates a new candidate file, never a live cutover. Protect the parent directory against concurrent writers and symlinks. Verify separately that the chosen snapshot belongs to the intended merchant. No retention schedule is installed.

## Approval contract

Use `openSqlitePayoutReview(filename, authority)` from `@minikwave/verification-core/sqlite`. See the installed declarations in `src/sqlite.d.ts`. The host must provide synchronous, authenticated lookups and short local transactions. Use a refreshed trusted projection for network-backed data. Do not perform payment network calls inside a callback.

- `epoch` is a host-controlled generation outside the backup. Rotate on every restore. `resolveOperator` resolves an opaque credential to an authenticated actor, role and non-secret session ID. `isSessionActive` must verify the current role, session status and expiry. Never use the credential as the session ID.
- `verifyFailure` must independently resolve the original payment, refund, failure balance transaction, eligibility, destination and evidence. Compare authenticated records to every field of the intent. Never echo user input to satisfy this callback. Use opaque, immutable references in place of bank details, secrets and customer data.
- `claimOnce` atomically reserves the stable key in a durable registry **outside the restore boundary**. Preserve it indefinitely for the payment lifetime. Return `first` only to the caller that created a new reservation. All other responses, errors, races and timeouts yield no instruction. If the registry can roll back with SQLite this guarantee does not hold. Never delete a reservation to retry. Resolve an uncertain handoff using independent records.
- `lookupPayment` retrieves verified payment evidence by stable key, including the original immutable intent, payment reference, success status and observation time. The business integration must verify provider authenticity and prevent other payment routes from bypassing the same registry.

## Steps

1. The assigned reviewer calls `propose(operationId, credential, destinationRef, evidenceRef)`. Only a matching failed refund with an open case, an established failure transaction and no outstanding conflict qualifies. Pending, missing and successful refunds cannot be used.
2. A different approver calls `review(proposal, credential)` to inspect the exact instruction, then `decide(proposal, credential, "approve")` or `"reject"`. Check amount, currency, order, transaction, refund, failure, recipient and evidence. Proposals expire five minutes after creation. A restored or expired proposal can be replaced after a fresh review.
3. The same approving session calls `reserve(proposal, credential)`. Check both sessions, eligibility, evidence freshness, generation and binding again. Only `code === "reserved"` with a non-null instruction allows the host to proceed through its own approved payment system. Use the stable key and idempotent delivery. A crash after the outside claim calls for investigation, never blind resend.
4. The reviewer calls `confirm(proposal, credential)`. Close the case only after a matching, current successful payment. A recorded failure reversal is preserved separately. `history(operationId, credential)` exposes the audit events to authenticated approvers.

The drill uses synthetic role and payment evidence and a separate local SQLite file as the outside registry. It snapshots an approved but unused proposal, consumes it on the original ledger, restores the earlier image and repeats the request. The changed epoch invalidates the old approval and the registry blocks a second instruction even after fresh approval. No real transfer occurs.

## Test a restored ledger against provider history

Run `node examples/stripe-refunds/compare-drill.mjs --fixture` for a local, network-free drill on Node 24. The same runtime code can run once on an isolated Railway verification service with Dockerfile.stripe-recovery, the CLI and a dedicated mounted /data directory. The opt-in entrypoint starts as root only for exclusive directory creation, then drops privileges before requesting the temporary test sandbox. Never supply production keys. Never restart a send after a lost response. Use a fresh scope only for a genuinely new test.

The drill uses one sandbox merchant and one refund per separate payment. It snapshots an initially successful refund, a pending refund, and an approved intent before its POST. The remote history must show a delayed failure with a failure balance transaction, one settled partial and one settled full refund. Read the complete refund list, each detail and the corresponding charge. Keep the failed case open. No recovery code sends a payment or a refund.

Two fresh SQLite restores use different paths and an independently opened claim registry outside the copied database. The second checks the remote statements again and stops before new postings. Claim payment, refund and operation keys together before publishing the first candidate. An interrupted reservation or unpublished staging file needs operator review. Never promote a staging file automatically. An existing reservation is not proof of delivery.

The sample keeps the registry and backups on the same test mount. It exercises application backup restore, not loss of the whole volume. Production must protect the registry, expected digest and trusted charge mapping outside the restore boundary and verify the actual merchant identity. This narrow path rejects multiple refunds per charge, unexpected data and quarantined files. Use the separate two-person procedure above for an inconsistent overpaid ledger.
