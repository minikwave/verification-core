# Calling the verifier from a staking front-end (Nexton example)

**Status:** design note. Nexton's deployed staking is TON-centric; its EVM contracts are
Foundry-tested source, not a live Ethereum product, and Nexton does not integrate Lido today.
Nothing here claims otherwise. The note shows where a read-only check would sit if Nexton (or any
Telegram-first front-end) offered Lido staking.

## Rule

The UI never renders "staked" or "withdrawn" from the front-end's own write path (wallet callback,
optimistic state, backend row). It renders those words only after the verifier returns `PASS`
for that exact claim. This is the same fail-closed idea as Nexton's draft finance PRs #28–#31
(fail-closed reads, claim/unstake finality, write auth, receipt journal + state machine), applied
to Lido evidence.

## Flow

```
wallet sends stETH.submit / WithdrawalQueue.claim   (user's wallet, not the backend)
        │ txHash
        ▼
backend journal row: SUBMITTED  {user, ethWei, txHash, expectedShares, expectedStethWei}
        │
        ▼
capture (read-only RPC, 2 providers)  ──►  verifyStake / verifyWithdrawal
        │
        ├─ PASS   → row STAKED / WITHDRAWN, UI shows it, proof reserved in ledger
        ├─ REVIEW → row PENDING, UI shows "pending", re-check on next block / finalization
        └─ BLOCK  → row HELD, UI shows nothing new, ops alert with reasons
```

- `expectedShares` comes from `stETH.getSharesByPooledEth(ethWei)` read at quote time, or from the
  user's share balance delta; `expectedStethWei` is the number the UI intends to display. The
  verifier tolerates the documented 1–2 wei stETH rounding but never a share difference.
- `operationId` is the journal row ID. Retrying the same row returns `retry` (idempotent); a second
  row presenting the same `TransferShares` log or the same withdrawal request ID is `BLOCK duplicateEvidence`.
- For Telegram-first flows the bot message is a view of the journal row, so it inherits the verdict.

## Minimal backend call

```js
import { verifyStake, createCaptureLedger } from "./verifier.mjs";
import { capture } from "./capture.mjs";

const ledger = createCaptureLedger();            // production: persistent SQLite ledger
const evidence = await capture(RPC_URL, "live", [row.txHash], []);
const v = verifyStake(row.claim, evidence, { operationId: row.id, ledger, minConfirmations: 64 });
await journal.transition(row.id, { PASS: "STAKED", REVIEW: "PENDING", BLOCK: "HELD" }[v.status], v.reasons);
```

## Not in scope

No custody, no signing, no transaction relaying, no yield promise. The verifier only decides what
the front-end is allowed to say.
