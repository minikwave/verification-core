# Recover a paid result without charging again

A report request times out. A replacement worker has an older backup and a receipt. Should it return a saved report, ask for a fresh lookup, or quarantine conflicting evidence?

Run the example from a checkout with Node 22.14 or 24.

```sh
node --test examples/provider-recovery/review.test.mjs
```

The [JSON cases](cases.json) contain a common fixture and 24 patches. For each case copy the fixture and replace each property named in the patch. A dot selects one child. A null value means the observation is unavailable. Check against each of the two expected policy verdicts. All 48 evaluations must have `dispatch: false`.

| Status | Next action | Example |
| --- | --- | --- |
| PASS | READ_EXISTING | Matching payment, receipt, current checkpoint and independently hashed bytes |
| REVIEW | RECONCILE | Timeout, missing provider record or unavailable checkpoint |
| BLOCK | QUARANTINE | Different provider, wrong amount, dispute, refunded payment, stale checkpoint or changed result |

## Boundaries

Authenticate the merchant account, payment lookup and receipt outside this example. Use the original order, canonical minor units, uppercase currency, authenticated provider and transaction IDs. Hash the saved artifact independently. Supply a trusted **current** per-order checkpoint from outside the restored snapshot. An opaque version only establishes equality. A rolled-back checkpoint or stale payment lookup can hide a later change.

This opt-in recovery review adds consistency checks to `decideCapture`. The v1 policy selects one amount for the capture decision. Here, a contradictory amount in *any* supplied field vetoes recovery. When a receipt has no amount and the matching payment has one, the strict policy still needs evidence and the supplemental policy can accept it. Neither policy issues a new charge.

The example does not verify signatures, reserve a first use, recover a lost identity, create a second order or grant a provider switch. Preserve the original operation ID across workers and enforce a single completion in a durable store. Even a PASS permits only reading an existing result. A failed or missing lookup alone cannot prove that no debit occurred.
