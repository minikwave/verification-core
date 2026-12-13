# One test charge across a full volume rollback

This opt-in example uses PostgreSQL as the dispatch and posting authority.
Only the local SQLite ledger is on the restored Railway volume. Neither files
on the same disk nor a second table in SQLite provide this separation.
Use a private QA database with a dedicated role, and back it up independently.
Never roll both stores back together. This is a single-merchant test harness,
not an unattended live refund worker.

Run `node examples/stripe-refunds/partial-test.mjs` offline. It uses real
SQLite and an in-memory registry double. For the network drill install pg
8.16.3 in the test image and pin the same Node runtime as the other drills.
The service must be verification-core-checks with /data, the private
VC_REGISTRY_URL and a new random 32-byte hex VC_PARTIAL_WRAP as secrets.
Use a Stripe sandbox only. Keep the run identifier fixed and unique.

1. Run `node examples/stripe-refunds/multi-volume.mjs --temporary --test-key RUN`
   with STRIPE_SANDBOX_KEY injected for this first invocation only.
   The fixture charges 1000 US cents and refunds 200. Wait for MULTI_BACKUP_READY.
   Create a **volume backup** at this point and wait for it to become available.
2. Deploy with `--advance unused RUN` on the same disk. After the next 300
   and 150, only 500 has posted. Wait for MULTI_RESTORE_READY. All three
   dispatch reservations are already outside SQLite.
3. Restore the step 1 backup as a new volume. Check the staged diff before
   accepting only the QA volume swap. The same --advance deployment now
   enters read-only provider recovery because the external phase is restore.
   Alternatively use `--recover unused RUN`. Check MULTI_RESTORED. The exact
   starting file digest, the missing post-backup sentinel, different volume,
   counts before/after, no provider writes and repeat replay are asserted.
   Retain the detached disk until reviewed. Remove the temporary variables.

Every operation is reserved before sending. An existing reservation never
authorizes another send. A missing dispatch, inconsistent evidence, an
incomplete list or uncertain result calls for investigation. Keep the run
on hold and compare dispatch records and provider history. Never delete a
reservation to force progress. The example intentionally asserts the exact
failure points of this drill. For a different interruption use projectPartials
with the original authenticated inputs and a fresh complete history, under
an exclusive lock. It can resume after the external commit or between local
writes. It has no provider send method. Registry rows are not a skip list
for rebuilding the local ledger.

The harness retains an encrypted test credential only for this drill, refuses
new provider work after one hour, and clears the ciphertext on completion.
On an aborted run revoke the test key and retire the wrapping secret. Do
not use a real key. Delayed failures and pending refunds require the
separate watch workflow. No simultaneous loss of PostgreSQL and Stripe
history was tested.

## Run the installed fixture

From a consumer directory, run:

```sh
node node_modules/@minikwave/verification-core/examples/stripe-refunds/partial-test.mjs
```

This offline fixture needs Node SQLite, with Node 24 recommended. It creates and cleans up a temporary ledger. It requires no key or network. The SQL registry uses a dedicated pg client, not a connection pool that changes sessions between queries. Use one connection per active transaction. The included registry is scoped to the QA schema. The opt-in provider harness and its credential setup are available only in the repository. No service process runs on install.

## Losing both stores

For a dual restore use the repository-only dual-loss.mjs harness. The normal
registry refuses missing dispatch rows. Only rebuildApprovedPartials can reconstruct
them under the following contract.

* Freeze all senders. Restore into separate, isolated candidates. Keep the
  original storage for forensics. Never restore a shared database in place.
* Keep a complete, authenticated manifest of approved operations outside the
  failure domain **before** the first dispatch. This fixture encrypts it and
  each pg_dump archive using independent nonces, with run and artifact type
  bound as authenticated data. Keep the wrapping key outside the backups.
* Compare the ledger hash and volume identity. Only restore a trusted dump
  into a fresh PostgreSQL database. Validate the payment, complete paginated
  list and each refund detail with the sandbox provider. Never treat amounts
  alone as proof. The recovery function trusts its caller to authenticate
  both the manifest and the provider history.
* Missing, pending, conflicting, duplicate or additional refunds put the
  entire order on hold. Keep the original work queue and escalate absent
  results. Stripe cannot reveal intent that never reached it. Never infer
  that a missing result permits resending, even after an idempotency key expires.
* Rebuild only a dispatch matched to a confirmed refund. The missing dispatch
  and the posting commit together. Re-run reconciliation if interrupted before
  finishing the SQLite projection. Publish only after identifiers, counts,
  balance, no outstanding work and zero provider writes have been verified.

The Railway exercise uses a disposable PostgreSQL 15 cluster in the test
container, a mounted SQLite volume, and a private, independent archive
database. The archive is not a live replica. Use a unique dr- identifier
followed by 14 lowercase hex digits, VC_DR_ARCHIVE (private QA archive URL)
and VC_DR_WRAP (32 random bytes encoded in hex) as ephemeral variables.
Start the local cluster with Unix socket access only and run as the QA image
entrypoint. No payment requests occur in build steps.

1. Run `node examples/stripe-refunds/dual-loss.mjs --temporary CONTACT RUN`
   in verification-core-checks. Wait for DUAL_BACKUP_READY after 200 cents
   and make a Railway /data backup. Wait for completion.
2. Deploy `--advance - RUN` on the original volume. A fresh cluster takes
   the first dump, refunds 300, saves the second dump, then refunds 150.
   DUAL_RESTORE_READY requires three records in both stores.
3. Replace only the QA volume from step 1 and recycle the container. The new
   empty cluster restores the 500-cent dump while the volume starts at 200.
   The phase fence permits reconciliation only. Seven conflicting histories
   must leave both candidates unchanged. DUAL_RESTORED requires three unique
   refunds totaling 650 and zero resends. A subsequent `--audit - RUN` on
   another fresh cluster validates the resulting dump without Stripe.
4. Remove ephemeral credentials. The final archive contains only the test
   registry with hashed identities. This demonstrates isolated recovery, not
   failover of a live database. Quarantine unexpected phase or digest changes.
   Aborted exercises need manual review. Never reset their phase to send.


### Independent approvals and never-sent work

For the four-approval variant append `--approvals` to **each** command above.
Use dedicated VC_OUTBOX_ARCHIVE (separate PostgreSQL service) and VC_OUTBOX_WRAP
(32 random bytes encoded as hex). Use a new run with dispatch frozen. An
Ed25519-signed fixture binds the operator, order, currency, operation IDs,
receipts and deadline. The test issuer does not represent a production approver.
The encrypted plan pins the signer. The authority and backup archive share
the third service, outside the SQLite volume and disposable registry.

1. Check UNSENT_BACKUP_READY, take the volume backup and advance as above.
2. Expect UNSENT_RESTORE_READY with two local postings, a discarded third
   response and one ready authorization. Both last refunds are 150 cents.
3. Restore the volume while starting a blank registry from the two-entry
   dump. Compare the entire Stripe charge, list and refund details before
   projecting the three matches. Only the remaining ready row may cross the
   database fence. Verify four distinct refunds, 800 cents, zero retries and
   no pending work. Run the audit after another restart, then clear temporary
   secrets. Retain the synthetic authorization history for audit.
4. Offline check on a fresh disposable PostgreSQL 15 cluster with pg 8 and
   local Unix sockets: create empty databases vc_authority, vc_original and
   vc_restored. Run `node examples/stripe-refunds/approval-qa.mjs --disposable-cluster`
   as the disposable postgres user. This uses an in-memory provider.

Never infer permission from an empty Stripe response. A fence committed just
before a crash, without a confirmed Stripe record, is ambiguous. Hold for
manual reconciliation. Never clear it on a timer. Missing approval history,
unknown receipts, expired permission to send, mismatches or an unavailable
authority also stop dispatch. A production deployment needs role-separated
signing, a pinned trust root, an independently durable authority with
restricted privileges and operator review for held work. Do not roll back
that authority with the other two stores. The sample assumes a trusted
database administrator and an autocommit client for the fence.


### Loss of all three working stores

The source checkout includes a separate, opt-in test in `triple-loss.mjs`.
It requires a trusted independent PostgreSQL backup service, a fresh volume
backup, an exclusive run, a unique run ID, the pinned signer and a protected
high-water mark. The registry and working authority are separate databases
in a disposable local PostgreSQL 15 cluster. Replacing the instance removes
both databases. The encrypted authority dump and ordered delta log reside
on the remote backup service. The backup service must never be rewound with
the three primary stores.

Run with the same isolated service, CLI and arguments as the preceding
drill, substituting `triple-loss.mjs`, VC_QUORUM_ARCHIVE and VC_QUORUM_WRAP.
Do not pass --approvals. Freeze other dispatchers throughout.

1. Use --temporary CONTACT RUN once. After QUORUM_BACKUP_READY take the
   Railway ledger volume backup. The authority backup predates key changes.
2. Use --advance - RUN on the original volume. A root-signed update rotates
   one approver, refreshes votes and withdraws one request. Expect
   QUORUM_RESTORE_READY after a second registry checkpoint and a third
   provider success whose reply is deliberately discarded.
3. Restore only the QA volume. The same advance command on the replacement
   restores both database candidates and replays the ordered log. It checks
   a prefix rollback and incomplete provider evidence before recovery.
   Expect four unique successful operations out of seven proposals. One
   withdrawn request, one lone voter and one retired-key quorum never send.
   Two 150-cent operations must have different provider IDs.
4. Use --audit - RUN on a fresh instance. Check the four postings and
   seven decisions without Stripe credentials. Retire the temporary settings.
   Keep the account in test mode. Investigate any hold before resuming.

The issuer controls membership, rotations and withdrawals. A vote binds
the exact signed plan, actor, key epoch and item. Two distinct active
operators are required at the dispatch fence. Rotation invalidates unspent
votes for the old epoch. Already fenced refunds retain the historical
quorum and must be reconciled. A withdrawal cannot reverse a fence.
A database uniqueness constraint serializes competing successors.

This is a recovery example. The backup service, its administrators and the
last committed checkpoint are trusted. Losing or rolling back the backup
itself requires separate evidence. An interrupted send with no matching
provider record needs investigation. Production issuers need independent
key custody and a durable external trust root. Never restore an untrusted
SQL dump. The fixture uses transient synthetic signing keys.

Offline, run `node examples/stripe-refunds/quorum-test.mjs` for the policy
checks. For the PostgreSQL concurrency test create the three disposable
databases described above in a **new** cluster and run
`node examples/stripe-refunds/quorum-qa.mjs --disposable-cluster`.

## Recovering a corrupt or rolled-back archive

Run `node examples/stripe-refunds/witness-test.mjs` offline. The installed
partial-refund check runs it too. A valid historical signature alone says
nothing about freshness. Each read challenges a separate witness with a
random nonce and authenticates the reply before accepting its public key.
The signed fields cover that challenge, run, revision, ciphertext digest and
signer version. Use the authenticated client for this step. The low-level
signature helper by itself cannot establish trust in a supplied public key.

The repository-only Railway drill uses an isolated OpenBao Transit Ed25519
key and a KV v2 compare-and-set record holding a second encrypted archive.
The application never receives that private key. It still needs the channel
secret and the wrapping secret held outside the restored disks. A writer
must acquire the expected revision and verify a fresh read before sending.
Treat a send marker without a recovery archive as unresolved. Check the
provider first. An unavailable or older witness, changed key during the
read, incomplete provider history, or unknown outcome blocks dispatch.

The disposable test has three commands. Use only a dedicated test project
and test identity. The seed command creates one real Stripe sandbox payment.
The script enforces the fixture service and mount names. Use an empty local
PostgreSQL cluster on each boot, the pg package and PostgreSQL client tools.
Start witness-service.mjs with the OpenBao binary on a separate private
service. The two services share a random 32-byte uppercase hex
VC_WITNESS_AUTH. Set VC_WITNESS_ARCHIVE to an isolated Railway PostgreSQL
URL and VC_WITNESS_WRAP to a separate random 32-byte hex value on the runner.
Keep the signer alive for the entire drill.

1. Run `remote-loss.mjs --temporary CONTACT RUN` with Node. RUN is dr-
   followed by 14 lowercase hex digits. Take a /data volume backup at
   BACKUP_READY. Do not repeat seed after an uncertain result.
2. Run `remote-loss.mjs --advance - RUN` on a new runner with that same
   disk. At RESTORE_READY restore the earlier volume and boot the same
   advance image. Check TAMPER and RESTORED. Restore only authenticated
   dumps in a disposable cluster. Never trust arbitrary dump input.
3. Run `remote-loss.mjs --audit - RUN` on another clean runner using
   the recovered disk. Check four postings, seven decisions and no sends.
   Clear the temporary secrets and terminate the fixture after verification.

The corrupt and authentic stale versions are injected sequentially before
the same recovery. The test validates a surviving external witness. It uses
one volatile development server for both signing and its encrypted copy.
It does not address rollback of that service, a compromised channel secret,
or loss of every copy. Production requires durable independent storage,
separate key and writer policies, TLS, and an independently protected
freshness record. Stop for investigation when these conditions cannot be met.
