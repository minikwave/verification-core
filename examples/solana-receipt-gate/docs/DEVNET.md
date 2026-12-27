# Solana devnet: status and runbook

**Status (2026-12-27): not deployed yet. Blocked on devnet SOL, not on code.**

| Step | Result |
|---|---|
| Throwaway deployer keypair | Created outside the repo (never committed). Address `9YdBTiEDGp4dtHC4kpocA5ejPfxVafGSnu6aCaeCiijH`, balance 0 SOL. |
| `solana airdrop` (CLI, `https://api.devnet.solana.com`, 2 / 1 / 1 / 0.5 SOL) | Refused: "airdrop request failed ... rate limit". Raw `requestAirdrop` RPC answers `410 The RPC faucet is closed on this cluster. Request test SOL at https://faucet.solana.com`. |
| faucet.solana.com (devnet, 5 SOL) | Cloudflare check did not complete, then "GitHub authentication is required. Please sign in with GitHub to use the faucet." Not used (no GitHub sign-in for the faucet in this run). |
| Program deploy, test mint, 4-case demo | Not run. |

Needed: about **1 devnet SOL** (program is 78,984 bytes; rent for the program data account plus a temporary buffer during deploy is roughly 0.55 SOL each, the buffer is refunded) plus about 0.05 SOL for the demo (mint, two token accounts, config, three receipts, fees).

The demo code is ready: `npm run demo -- --network devnet` (below). The localhost guard stays the default; devnet is an explicit opt-in, and the script refuses any cluster whose genesis hash is not devnet's (`EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`) and any RPC host containing `mainnet`. Local mode was re-run after the change: 4/4 agreement, merchant delta exactly 1.000000 (`local-validator-demo-output.txt`).

## Runbook (once the deployer has ~1 devnet SOL)

```bash
KEY=/path/outside/repo/deployer.json          # throwaway, chmod 600, never committed
solana config set --url https://api.devnet.solana.com --keypair $KEY
solana balance                                 # expect >= 1 SOL (devnet)

cd program && cargo build-sbf --arch v0
solana program deploy target/deploy/solana_receipt_gate.so \
  --program-id target/deploy/solana_receipt_gate-keypair.json
PROGRAM_ID=$(solana-keygen pubkey target/deploy/solana_receipt_gate-keypair.json)

cd ../scripts
PROGRAM_ID=$PROGRAM_ID FUNDER_KEYPAIR=$KEY npm run demo -- --network devnet | tee ../docs/devnet-demo-output.txt
```

Devnet mode: the funder keypair is the receipt authority and pays rent and fees; payer and merchant are in-memory throwaway keys (the payer gets 0.01 SOL from the funder for fees). A fresh test mint (6 decimals) is created each run. Receipt hashes include a random run tag, so the demo can be re-run on the same program (it skips `InitConfig` when the config PDA already belongs to the funder). At the end it prints Solana Explorer links (`?cluster=devnet`) for the program, the mint and every transaction, including the three failed `Pay` transactions, which land on-chain as failed (`skipPreflight`).

## Record (fill in after deploy)

| Item | Explorer |
|---|---|
| Program id | `<pending>` |
| Test mint | `<pending>` |
| init_config | `<pending>` |
| record_receipt ×3 | `<pending>` |
| pay happy (EXECUTED) | `<pending>` |
| pay amount+1 (FAILED AMOUNT_MISMATCH) | `<pending>` |
| pay expired (FAILED RECEIPT_EXPIRED) | `<pending>` |
| pay reused (FAILED RECEIPT_USED) | `<pending>` |
