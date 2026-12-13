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
