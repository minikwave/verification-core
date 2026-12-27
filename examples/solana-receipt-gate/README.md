# solana-receipt-gate

An SPL token transfer executes **only if a recorded receipt exists** for it: exact amount, exact payee, not expired (Solana `Clock`), never used before. On PASS the program marks the receipt used and then moves the tokens with a **real SPL Token `Transfer` CPI** (payer → payee). Anything else fails with a custom error and **moves 0 tokens**.

Same design as the Starknet example (`examples/starknet-receipt-gate`): a registry of receipts written by one authority, a gate that consumes the receipt *before* funds move, the same four demo cases (happy / amount+1 / expired / reused), and an off-chain pre-verdict from verification-core `decideCapture`.

> **Status: proof of concept.** Synthetic receipts, a synthetic **test mint** (6 decimals) created on the spot, real SPL Token transfers on a **local validator / LiteSVM**. Not audited. Not on mainnet. Devnet: the demo supports an explicit `--network devnet` mode, but the program is **not deployed to devnet yet** (blocked on devnet SOL: the RPC faucet is closed and faucet.solana.com needs GitHub sign-in; see `docs/DEVNET.md`). Do not use with real funds.

## Program (native `solana-program`, `program/`)

Native Solana program (no Anchor, see "Toolchain choice" below). One program plays both roles the Starknet example splits into `ReceiptRegistry` + `ReceiptGate`.

| Instruction | Accounts | What it does |
|---|---|---|
| `0 InitConfig` | authority (signer), config PDA `["config"]`, system program | One time: stores the receipt authority. Second call fails `ALREADY_INITIALIZED`. |
| `1 RecordReceipt { hash: [u8;32], amount: u64, payee: Pubkey, expires_at: i64 }` | authority (signer), config PDA, receipt PDA `["receipt", hash]`, system program | Authority only (`NOT_AUTHORITY` otherwise). Creates the receipt PDA `{amount, payee, expires_at, used=false}`. Re-registering the same hash fails `ALREADY_REGISTERED`. |
| `2 Pay { hash, amount, payee }` | payer (signer), receipt PDA, payer token account, payee token account, SPL Token program | Checks, in order: receipt PDA exists and is owned by the program (`UNKNOWN_RECEIPT`), unused (`RECEIPT_USED`), `Clock.unix_timestamp < expires_at` (`RECEIPT_EXPIRED`), exact amount (`AMOUNT_MISMATCH`), payee matches both the instruction arg **and the destination token account's owner** (`PAYEE_MISMATCH`). Then sets `used = true` and CPIs SPL Token `Transfer`. If the transfer fails, the whole transaction reverts and the receipt stays unused. |

Error codes (`custom program error`): 1 `INVALID_INSTRUCTION`, 2 `UNKNOWN_RECEIPT`, 3 `RECEIPT_USED`, 4 `RECEIPT_EXPIRED`, 5 `AMOUNT_MISMATCH`, 6 `PAYEE_MISMATCH`, 7 `NOT_AUTHORITY`, 8 `ALREADY_REGISTERED`, 9 `ALREADY_INITIALIZED`, 10 `BAD_TOKEN_PROGRAM`, 11 `BAD_ACCOUNT`.

## Toolchain choice (honest)

Built on an aarch64 Linux sandbox:

- **Anchor: not used.** Anza publishes Agave CLI binaries for x86_64 Linux only, and building `anchor-cli` + an Agave toolchain from source on a 2-core aarch64 box did not fit the time box. A native `solana-program` 2.2 program keeps the PoC small and dependency-light.
- **Build:** `cargo-build-sbf` 4.6.0 (installed with `cargo install cargo-build-sbf`, which downloads platform-tools v1.58 for aarch64). Built with `--arch v0` so the same `.so` loads in LiteSVM 0.6 and in solana-test-validator 2.3.
- **Rust tests:** LiteSVM 0.6 (`program/tests/gate.rs`) loads the compiled `.so` together with the real SPL Token program bundled in LiteSVM.
- **Local validator:** official Agave release `solana-test-validator` (x86_64 build) run under `qemu-x86_64` user-mode emulation. Agave 4.5.2 refuses to start in this sandbox (`assertion failed: io_uring_supported()`), so the demo uses Agave **2.3.13**. On a normal x86_64 machine or macOS the official installer works directly.

## Reproduce

```bash
# 1. build the program (SBF v0)
cd program && cargo build-sbf --arch v0

# 2. Rust tests (LiteSVM): happy path + negatives, balances checked
cargo test

# 3. off-chain pre-verdict tests (no validator)
cd ../scripts && npm i && npm test

# 4. local validator demo (localhost only)
PROGRAM_ID=$(solana-keygen pubkey ../program/target/deploy/solana_receipt_gate-keypair.json)
solana-test-validator --reset   # fresh ledger each run; the demo refuses a ledger it already used --bpf-program $PROGRAM_ID ../program/target/deploy/solana_receipt_gate.so &
PROGRAM_ID=$PROGRAM_ID npm run demo

# 5. devnet (explicit opt-in, test mint only): see docs/DEVNET.md
PROGRAM_ID=<deployed id> FUNDER_KEYPAIR=<throwaway devnet keypair outside the repo> npm run demo -- --network devnet
```

By default the demo refuses any RPC URL that isn't localhost; `--network devnet` is the only other mode, and it refuses any cluster whose genesis hash is not devnet's and any `mainnet` host. In local mode all demo keypairs (authority, payer, merchant, mint) are generated in memory and discarded. The program deploy keypair that `cargo build-sbf` writes under `program/target/deploy/` is gitignored, as is every `*-keypair.json`. Nothing here touches mainnet.

Recorded output in `docs/`: `build-sbf-output.txt`, `cargo-test-output.txt`, `prejudge-check-output.txt`, `local-validator-demo-output.txt`.

The example's tests are not picked up by the repo-root `npm test` (`node --test`): the Rust tests are under `program/tests/*.rs` and the TS check is named `prejudge.check.ts`. No hosted CI: everything is run locally.

Local validator demo (`docs/local-validator-demo-output.txt`), test mint, payer funded with 5.000000:

```
case                   offchain                 onchain                  payer                 merchant              receipt used
happy path             PASS                     EXECUTED 3MiUnmF6wu…     5.000000→4.000000     0.000000→1.000000     true
amount +1 minor unit   BLOCK(AMOUNT_MISMATCH)   FAILED AMOUNT_MISMATCH   4.000000→4.000000     1.000000→1.000000     false
expired                BLOCK(RECEIPT_EXPIRED)   FAILED RECEIPT_EXPIRED   4.000000→4.000000     1.000000→1.000000     false
reused receipt         BLOCK(RECEIPT_USED)      FAILED RECEIPT_USED      4.000000→4.000000     1.000000→1.000000     true (from the first pay)
```

Merchant delta is exactly one 1.000000 transfer; off-chain and on-chain verdicts agree 4/4.

Rust tests (`docs/cargo-test-output.txt`, 9 passed): happy path with balance checks; amount+1; expired (`now >= expires_at` via a warped `Clock`); reused; payee mismatch (both a wrong payee argument and a correct argument with a destination token account owned by someone else); unknown receipt; non-authority `record_receipt`; re-registering a hash; a receipt for more than the payer holds (checks pass, SPL transfer fails, whole tx reverts, receipt stays unused). Every negative asserts 0 tokens moved.

## Honest status / limitations

- **PoC only.** Synthetic receipts and a test mint made by the demo. The SPL transfer is real (SPL Token program, CPI), but only on a local validator / LiteSVM.
- The off-chain pre-verdict (`scripts/prejudge.ts`) calls verification-core `decideCapture` directly (amount/identity contract and single-use ledger). Expiry (chain clock) and payee binding are Solana-specific and are checked before it, as in the Starknet example.
- Single trusted recorder (the config authority). No signed attestations on receipts yet. The receipt hash is an opaque 32-byte id chosen by the recorder.
- Classic SPL Token only (not Token-2022). Receipt accounts are never closed, so their rent is not reclaimed.
- Not audited. No mainnet deployment. Devnet deployment pending (runbook in `docs/DEVNET.md`).

## Next steps

1. Signed receipt attestations (ed25519 precompile check) instead of a trusted recorder.
2. Token-2022 support and closing used receipts to reclaim rent.
3. Optional Anchor port once an x86_64 build host is available.
4. Public devnet demo with a throwaway test mint.

## License

MIT, © 2026 Blockwave Labs.
