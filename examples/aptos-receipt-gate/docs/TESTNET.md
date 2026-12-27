# Aptos testnet deployment

**Status (2026-12-27): not deployed yet — blocked on testnet APT funding.**

The demo now supports Aptos **testnet** behind an explicit flag (default stays local testnet with the localhost guard; mainnet is refused):

```bash
cd scripts && npm i
APTOS_TESTNET_KEYS=/path/outside/repo/keys.json npm run demo -- --network testnet
```

- `keys.json` holds three throwaway ed25519 keys (`admin` = publisher + receipt authority, `payer`, `merchant`). It is never committed.
- The script makes **no faucet calls** on testnet. It checks `chain_id == 2` and that `admin` holds ≥ 0.4 APT (one 1-APT faucet mint each is enough; publish max gas is capped at 300k units on testnet) and `payer` ≥ 0.05 APT, then publishes, runs the same four cases, and prints every tx hash with an Aptos Explorer link (`?network=testnet`).
- Receipt hashes get a per-run suffix on testnet so the demo can be re-run against the same published module.

## Why it is blocked

- Testnet APT only comes from the official faucet, which now requires a human Google sign-in (https://aptos.dev/network/faucet; https://aptos.dev/build/apis/faucet-api: "Testnet requires Google sign-in … There is no agent-registration shortcut"). `aptos account fund-with-faucet` / SDK `fundAccount` are documented for devnet only.
- Once the throwaway `admin` and `payer` addresses are funded from that page, the command above is the whole deployment.

## Deployment record

| item | value |
|---|---|
| network | Aptos testnet (chain id 2) |
| module | _pending_ |
| publish tx | _pending_ |
| init / mint / record_receipt txs | _pending_ |
| happy path (EXECUTED) | _pending_ |
| amount +1 (ABORTED 6) | _pending_ |
| expired (ABORTED 5) | _pending_ |
| reused (ABORTED 4) | _pending_ |

Synthetic receipts and a synthetic test FA (`mUSD`) only. Not audited. No mainnet.
