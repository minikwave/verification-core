# starknet-receipt-gate

A payment call executes **only if a verified receipt exists** for it — exact amount, exact payee, not expired, never used before. On PASS the gate moves a **real ERC-20 amount** (`transfer_from` payer → payee). Anything else reverts and **moves 0 tokens**.

This takes the PASS/BLOCK decision from [verification-core](https://github.com/minikwave/verification-core) (Blockwave Labs' receipt-verification library) and moves it to a Starknet execution boundary.

> **Status: proof of concept.** Synthetic data and a synthetic test token (`MockERC20`, mUSD), real ERC-20 transfers on a local devnet only. Not audited. Not deployed to Sepolia or mainnet. Do not use with real funds.

## Contracts (Cairo 1, `contracts/`)

| Contract | What it does |
|---|---|
| `ReceiptRegistry` | `record_receipt(receipt_hash: felt252, amount: u256, payee: ContractAddress, expires_at: u64)` (owner only; re-registering the same hash reverts `ALREADY_REGISTERED`) · `is_valid(hash, now)` · `get_receipt(hash)` · `mark_used(hash)` (gate only, works once) · `set_gate(gate)` (owner, one time) |
| `ReceiptGate` | constructor `(registry, token)` · `validate_payment(hash, amount, payee) -> 'PASS' \| reason` (a view in the style of an AA `__validate__`) · `pay(hash, amount, payee)`: only when the verdict is `PASS`, calls `mark_used` and then `token.transfer_from(caller, payee, amount)` (the payer must `approve` the gate first); otherwise it reverts with the reason. The receipt is consumed *before* funds move, and a failed transfer reverts the whole tx, so the receipt is not left consumed. `paid_to` / `total_paid` are an accounting mirror; token balances are the source of truth. |
| `MockERC20` | Minimal synthetic ERC-20 (`mUSD`, 6 decimals): `balance_of`, `allowance`, `approve`, `transfer`, `transfer_from`, `total_supply`. Whole supply minted once in the constructor, no public mint. Test token only. |

Reason codes: `UNKNOWN_RECEIPT`, `RECEIPT_USED`, `RECEIPT_EXPIRED` (`block_timestamp >= expires_at`), `AMOUNT_MISMATCH`, `PAYEE_MISMATCH`; from the token: `INSUFFICIENT_ALLOWANCE`, `INSUFFICIENT_BALANCE`.

## Reproduce

Tested with Scarb 2.22.0, Starknet Foundry (snforge) 0.65.0, starknet-devnet 0.12.0, Node 22, starknet.js 11.

```bash
# unit tests (12 tests: happy path with ERC-20 balance checks + amount+1 / expired / reused / re-registration
# + 4 hardening checks + 3 token-side refusals: no allowance, allowance 1 short, drained balance)
cd contracts && snforge test
cd scripts && npm i && npm test   # 6 offline pre-verdict tests, no devnet

# devnet demo: deploys mUSD + registry + gate, funds payer (5 mUSD), payer approves gate,
# then 1 executed, 3 refused, with off-chain vs on-chain verdicts and real balances
starknet-devnet --seed 0 & (cd contracts && scarb build) && (cd scripts && npm i && npm run demo)
```

The demo script refuses any RPC URL that isn't localhost.

Recorded output: `docs/scarb-build-output.txt`, `docs/snforge-test-output.txt`, `docs/devnet-demo-output.txt`. No hosted CI: everything is run locally.

```
case                   offchain                 validate          onchain                    payer mUSD            merchant mUSD         receipt used
happy path             PASS                     PASS              EXECUTED 0xe6a4…           5.000000→4.000000     0.000000→1.000000     true
amount +1 minor unit   BLOCK(AMOUNT_MISMATCH)   AMOUNT_MISMATCH   REVERTED AMOUNT_MISMATCH   4.000000→4.000000     1.000000→1.000000     false
expired                BLOCK(RECEIPT_EXPIRED)   RECEIPT_EXPIRED   REVERTED RECEIPT_EXPIRED   4.000000→4.000000     1.000000→1.000000     false
reused receipt         BLOCK(RECEIPT_USED)      RECEIPT_USED      REVERTED RECEIPT_USED      4.000000→4.000000     1.000000→1.000000     true (from the first pay)
```

## Honest status / limitations

- **PoC only.** Synthetic receipts. The ERC-20 transfer is **now real on devnet** (`transfer_from` payer → payee, verified by balances in snforge and the devnet demo), but the token is our own minimal `MockERC20`, not STRK/USDC and not an audited OpenZeppelin token.
- The gate is a standalone contract that applies a `__validate__`-style check. It is **not yet a full account-abstraction account**: wiring the check into an account's `__validate__`/`__execute__` is next.
- The off-chain pre-verdict (`scripts/prejudge.ts`) calls verification-core v0.2.0 `decideCapture` directly (amount/identity contract and single-use ledger). Expiry and payee binding are Starknet-specific and are checked before it. In the devnet demo the off-chain verdict and the on-chain result agree on all four cases.
- Single trusted registrar (the owner). No signatures or attestations on receipts yet.
- No Sepolia or mainnet deployment. Not audited.

## Next steps

1. AA account with the receipt check in `__validate__`.
2. ~~Real ERC-20 transfer instead of the mock ledger~~ done with `MockERC20` on devnet; next: swap in the OpenZeppelin ERC-20 component or devnet's predeployed STRK.
3. Signed receipt attestations (the registry owner is currently a trusted recorder).
4. Public Sepolia demo.

## License

MIT, © 2026 Blockwave Labs.
