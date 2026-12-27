# aptos-receipt-gate

A payment executes **only if a verified receipt exists** for it: exact amount, exact payee, not expired, never used before, and **signed (ed25519) by the registry's authority key**. On PASS the gate marks the receipt used and then moves a synthetic test fungible asset (`mUSD`) payer → payee. Anything else aborts with a distinct error code and **moves 0**.

This is the Aptos/Move sibling of [`starknet-receipt-gate`](../starknet-receipt-gate) (branch `examples/starknet-receipt-gate`): same Registry + gate design, same four demo cases, and the same off-chain pre-verdict built on [verification-core](https://github.com/minikwave/verification-core) v0.2.0 `decideCapture`.

> **Status: proof of concept.** Synthetic receipts and a synthetic test asset. Verified by Move unit tests (13/13 pass) and one recorded local-testnet run (`docs/local-testnet-demo-output.txt`, 4/4 cases as expected). Not audited. Aptos testnet: the demo runs there behind an explicit `--network testnet` flag, but the deployment is **pending testnet APT funding** (the official testnet faucet requires a human Google sign-in), see [`docs/TESTNET.md`](docs/TESTNET.md). Not deployed to mainnet. Do not use with real funds.

## Move module (`move/sources/receipt_gate.move`)

| Part | Functions |
|---|---|
| Registry | `init(admin, authority_pubkey)` (publisher only, once; also creates the mUSD test FA) · `record_receipt(authority, hash: vector<u8>, amount: u64, payee: address, expires_at: u64)` stored in a `Table`, authority only, 32-byte hash, re-registering aborts `E_ALREADY_REGISTERED` · views `is_registered`, `is_used`, `total_paid` |
| Gate | `#[view] validate_payment(hash, amount, payee, signature) -> u64` (0 = PASS, else the code `execute_gated` would abort with) · `execute_gated(payer, hash, amount, payee, signature)`: checks, then **marks the receipt used, then** `primary_fungible_store::transfer(payer → payee, amount)`. An abort anywhere (including inside the FA transfer) reverts the whole transaction, so a failed transfer never leaves the receipt consumed. |
| MockUSD | Managed fungible asset `mUSD` (6 decimals) created under the module address, `mint_test(admin, to, amount)` admin-only. Test asset only. |

Signed message (authority key, ed25519, `signature_verify_strict`):
`b"APTOS_RECEIPT_GATE_V1" || hash || bcs(amount: u64) || bcs(payee: address) || bcs(expires_at: u64)`, exposed as `receipt_message(...)` and mirrored in `scripts/prejudge.ts`.

Check order and abort codes: `E_UNKNOWN_RECEIPT` 3 → `E_RECEIPT_USED` 4 → `E_RECEIPT_EXPIRED` 5 (`timestamp::now_seconds() >= expires_at`) → `E_AMOUNT_MISMATCH` 6 → `E_PAYEE_MISMATCH` 7 → `E_BAD_SIGNATURE` 8. Admin/setup: `E_NOT_ADMIN` 1, `E_ALREADY_REGISTERED` 2, `E_NOT_INITIALIZED` 9, `E_ALREADY_INITIALIZED` 10, `E_BAD_HASH` 11, `E_BAD_PUBKEY` 12. The framework's own `EINSUFFICIENT_BALANCE` (0x10004) surfaces from the FA withdraw.

Design note: the task sketch had `execute_gated(payer, hash, amount, payee)`. The signature has to come from somewhere, so the payer presents the authority-signed receipt as a fifth argument; the registry stores only the authority's public key.

## Reproduce

Tested with Aptos CLI 9.7.0 (official release binary `aptos-cli-9.7.0-Linux-aarch64.zip`; x86_64 builds exist too), AptosFramework `mainnet` branch, Node 22, `@aptos-labs/ts-sdk` 8.0.2.

```bash
# Move unit tests (13): happy path with FA balance checks + amount+1 / expired / reused /
# payee mismatch / signature by another key / signature over different terms / malformed
# signature / unknown receipt / re-registration / non-authority record / insufficient
# balance (reverts incl. mark-used) / view verdicts on refusals with 0 moved
cd move && aptos move test --dev

# Off-chain pre-verdict (8 tests, no chain): verification-core decideCapture + expiry,
# payee binding and ed25519 signature check; includes "refused attempt does not consume"
cd scripts && npm i && npm test

# Local-testnet demo (recorded: docs/local-testnet-demo-output.txt)
# faucet on, no indexer API / txn stream needed
aptos node run-local-testnet --force-restart --assume-yes --no-txn-stream
cd scripts && npm i && npm run demo      # needs `aptos` on PATH (or APTOS_BIN)

# Aptos testnet (explicit flag; pre-funded throwaway keys kept outside the repo; never mainnet)
APTOS_TESTNET_KEYS=/path/outside/repo/keys.json npm run demo -- --network testnet
```

The demo generates throwaway in-memory keys (nothing written to disk), funds them from the **local** faucet, compiles + publishes the package under the admin address, mints 5 mUSD to the payer, records three receipts, and runs: happy path, amount +1 minor unit, expired, reused receipt. For each it prints the off-chain verdict, the `validate_payment` view verdict, the committed tx outcome (`EXECUTED` / `ABORTED <code>`), mUSD balances before→after, and `is_used`. It refuses any node or faucet URL that is not `127.0.0.1`/`localhost`, and checks `chain_id == 4`.

Recorded output: `docs/move-test-output.txt`, `docs/prejudge-check-output.txt`, `docs/local-testnet-demo-output.txt`. No hosted CI: everything is run locally. These example tests are not picked up by the root `npm test` (`node --test`): the Move tests run under the Aptos CLI and the TS checks are named `*.check.ts` and run via this folder's own `npm test`.

Recorded local-testnet run (Aptos CLI 9.7.0 local testnet, chain id 4; full output with module/payer/merchant addresses in `docs/local-testnet-demo-output.txt`):

```
case                  offchain                validate         onchain                  payer mUSD         merchant mUSD      receipt used
happy path            PASS                    PASS             EXECUTED 0xd5cc…         5.000000→4.000000  0.000000→1.000000  true
amount +1 minor unit  BLOCK(AMOUNT_MISMATCH)  AMOUNT_MISMATCH  ABORTED AMOUNT_MISMATCH  4.000000→4.000000  1.000000→1.000000  false
expired               BLOCK(RECEIPT_EXPIRED)  RECEIPT_EXPIRED  ABORTED RECEIPT_EXPIRED  4.000000→4.000000  1.000000→1.000000  false
reused receipt        BLOCK(RECEIPT_USED)     RECEIPT_USED     ABORTED RECEIPT_USED     4.000000→4.000000  1.000000→1.000000  true

off-chain verdict and on-chain result agree on all 4 cases: true
total moved payer→merchant: 1.000000 mUSD (expected 1.000000)
```

`receipt used` is `true` on the reused row because order-1 was consumed by the happy path; the refused attempt itself changed nothing (balances unchanged, tx aborted).

## Honest status / limitations

- **PoC only.** Synthetic receipts, synthetic `mUSD` managed FA (not APT/USDC). Verified by Move unit tests (the Move VM with the real framework, `primary_fungible_store` transfers and `aptos_std::ed25519`) and by one recorded run on a single-validator **local** testnet. Not run on Aptos testnet/devnet.
- **Local testnet only.** The demo was recorded once on `aptos node run-local-testnet` (single validator, faucet, no indexer). The script funds accounts with `waitForIndexer: false` (no indexer API runs) and with 10 APT each, since the SDK default max gas (2,000,000 units × 100 octas) for the package publish exceeds 1 APT. Addresses and tx hashes in the recorded output are from throwaway keys on a local chain and are not reproducible elsewhere.
- The off-chain pre-verdict maps the attempt onto `decideCapture` (amount/identity contract and single-use ledger). Expiry, payee binding and the ed25519 signature are Aptos-specific and are checked around it, in the same order as the module (except "used", which the off-chain ledger reports last).
- Single authority key, set once at `init`; no key rotation or multi-signer attestations yet.
- Aptos testnet deployment pending funding (`docs/TESTNET.md`). No mainnet deployment. Not audited.

## Next steps

1. Key rotation / multiple authorities; receipt revocation.
2. Swap mUSD for a real test FA (e.g. a testnet USDC) and a public testnet demo.

## License

MIT, © 2026 Blockwave Labs.
