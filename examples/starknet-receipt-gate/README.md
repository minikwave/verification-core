# starknet-receipt-gate

A payment call executes **only if a verified receipt exists** for it — exact amount, exact payee, not expired, never used before. Anything else reverts and **moves 0 funds**.

This takes the PASS/BLOCK decision from [verification-core](https://github.com/minikwave/verification-core) (Blockwave Labs' receipt-verification library) and moves it to a Starknet execution boundary.

> **Status: proof of concept.** Synthetic data, mock payments (an internal ledger, no token transfers), local devnet only. Not audited. Not deployed to Sepolia or mainnet. Do not use with real funds.

## Contracts (Cairo 1, `contracts/`)

| Contract | What it does |
|---|---|
| `ReceiptRegistry` | `record_receipt(receipt_hash: felt252, amount: u256, payee: ContractAddress, expires_at: u64)` (owner only; re-registering the same hash reverts `ALREADY_REGISTERED`) · `is_valid(hash, now)` · `get_receipt(hash)` · `mark_used(hash)` (gate only, works once) · `set_gate(gate)` (owner, one time) |
| `ReceiptGate` | `validate_payment(hash, amount, payee) -> 'PASS' \| reason` (a view in the style of an AA `__validate__`) · `pay(hash, amount, payee)` runs the mock payment only when the verdict is `PASS`; otherwise it reverts with the reason. The receipt is consumed *before* funds move. |

Reason codes: `UNKNOWN_RECEIPT`, `RECEIPT_USED`, `RECEIPT_EXPIRED` (`block_timestamp >= expires_at`), `AMOUNT_MISMATCH`, `PAYEE_MISMATCH`.

## Reproduce

Tested with Scarb 2.22.0, Starknet Foundry (snforge) 0.65.0, starknet-devnet 0.12.0, Node 22, starknet.js 11.

```bash
# unit tests (9 tests: happy path + amount+1 / expired / reused / re-registration + 4 hardening checks)
cd contracts && snforge test
cd scripts && npm i && npm test   # 6 offline pre-verdict tests, no devnet

# devnet demo: 1 executed, 3 refused, side-by-side off-chain vs on-chain verdicts
starknet-devnet --seed 0 & (cd contracts && scarb build) && (cd scripts && npm i && npm run demo)
```

The demo script refuses any RPC URL that isn't localhost.

Recorded output: `docs/snforge-test-output.txt`, `docs/devnet-demo-output.txt`.

```
case                   offchain                 validate          onchain                    moved
happy path             PASS                     PASS              EXECUTED 0x4c96…           1000000
amount +1 minor unit   BLOCK(AMOUNT_MISMATCH)   AMOUNT_MISMATCH   REVERTED AMOUNT_MISMATCH   0
expired                BLOCK(RECEIPT_EXPIRED)   RECEIPT_EXPIRED   REVERTED RECEIPT_EXPIRED   0
reused receipt         BLOCK(RECEIPT_USED)      RECEIPT_USED      REVERTED RECEIPT_USED      0
```

## Honest status / limitations

- **PoC only.** Synthetic receipts, and the "payment" is a mock ledger (`paid_to`, `total_paid`). No ERC-20 transfer yet.
- The gate is a standalone contract that applies a `__validate__`-style check. It is **not yet a full account-abstraction account**: wiring the check into an account's `__validate__`/`__execute__` is next.
- The off-chain pre-verdict (`scripts/prejudge.ts`) calls verification-core v0.2.0 `decideCapture` directly (amount/identity contract and single-use ledger). Expiry and payee binding are Starknet-specific and are checked before it. In the devnet demo the off-chain verdict and the on-chain result agree on all four cases.
- Single trusted registrar (the owner). No signatures or attestations on receipts yet.
- No Sepolia or mainnet deployment. Not audited.

## Next steps

1. AA account with the receipt check in `__validate__`.
2. Real ERC-20 (STRK/USDC on devnet) transfer instead of the mock ledger.
3. Signed receipt attestations (the registry owner is currently a trusted recorder).
4. Public Sepolia demo.

## License

MIT, © 2026 Blockwave Labs.
