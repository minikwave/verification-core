# Starknet Sepolia deployment (testnet only)

Network: **Starknet Sepolia** (`SN_SEPOLIA`), public RPC `https://starknet-sepolia.drpc.org` (account deploy via `https://starknet-sepolia-rpc.publicnode.com`). Run finished 2026-12-27T12:38:05.322Z.

Test token only (`MockERC20`, mUSD, 6 decimals, no public mint). Throwaway deployer funded with 100 **testnet** STRK from the Starknet Foundation faucet (starknet-faucet.vercel.app). No mainnet, no real funds. Not audited. The deployer key lives only outside the repo and is not published.

## Contracts

| Contract | Address | Class hash | Explorer |
|---|---|---|---|
| MockERC20 | `0x3c932be75546358b722576a72a19d128d0ba9030ea160229f04ef2292d620d2` | [`0x7da1e89b86…`](https://sepolia.voyager.online/class/0x7da1e89b862a330d46bbe4fa0cc48fbb9f288c857fe74854f84df2d31f36aa2) | [Voyager](https://sepolia.voyager.online/contract/0x3c932be75546358b722576a72a19d128d0ba9030ea160229f04ef2292d620d2) · [Starkscan](https://sepolia.starkscan.co/contract/0x3c932be75546358b722576a72a19d128d0ba9030ea160229f04ef2292d620d2) |
| ReceiptRegistry | `0x484a09c32ea9a57c291f476f6b4d56385265bf30f94c897d8aba78ce57d314f` | [`0x2a10badd9f…`](https://sepolia.voyager.online/class/0x2a10badd9f8d60455c22a9b3c884a3fe4e992cac10f47a43de4440e619474f2) | [Voyager](https://sepolia.voyager.online/contract/0x484a09c32ea9a57c291f476f6b4d56385265bf30f94c897d8aba78ce57d314f) · [Starkscan](https://sepolia.starkscan.co/contract/0x484a09c32ea9a57c291f476f6b4d56385265bf30f94c897d8aba78ce57d314f) |
| ReceiptGate | `0x1f1bb9152285e892cc116eafba175613d8d75564761b1223c65a1a9b7751309` | [`0x3fbb3160c1…`](https://sepolia.voyager.online/class/0x3fbb3160c14f42864a9857282f171838b2e13e3387a08b016001704d64dbcd6) | [Voyager](https://sepolia.voyager.online/contract/0x1f1bb9152285e892cc116eafba175613d8d75564761b1223c65a1a9b7751309) · [Starkscan](https://sepolia.starkscan.co/contract/0x1f1bb9152285e892cc116eafba175613d8d75564761b1223c65a1a9b7751309) |

## Accounts

| Role | Address | Explorer |
|---|---|---|
| Deployer = registry owner = payer (OpenZeppelin account, class `0x05b4b537eaa2399e3aa99c4e2e0208ebd6c71bc1467938cd52c798c601e43564`) | `0x46a3ee136e15f7c372ab4dc9d3f2259e56f23a4e08d513ee9c093dbf52eb701` | [Voyager](https://sepolia.voyager.online/contract/0x46a3ee136e15f7c372ab4dc9d3f2259e56f23a4e08d513ee9c093dbf52eb701) |
| Merchant (receiving address only, never deployed) | `0x11bb5872801f409a574996b878d8fa3fc21bae813cd6ccc769b6cbf46fdcf3c` | [Voyager](https://sepolia.voyager.online/contract/0x11bb5872801f409a574996b878d8fa3fc21bae813cd6ccc769b6cbf46fdcf3c) |

## Setup transactions

| Step | Tx hash | Links |
|---|---|---|
| Faucet → deployer (100 test STRK) | `0x47443311be74f6b34d64f0d20d4cad69c7c5efff05c753df753088a0bc6b5ac` | [Voyager](https://sepolia.voyager.online/tx/0x47443311be74f6b34d64f0d20d4cad69c7c5efff05c753df753088a0bc6b5ac) · [Starkscan](https://sepolia.starkscan.co/tx/0x47443311be74f6b34d64f0d20d4cad69c7c5efff05c753df753088a0bc6b5ac) |
| Deploy account (OZ) | `0x66661fba74acf3446a66855a296b512a72e3120045416cf5e311b49db2a1333` | [Voyager](https://sepolia.voyager.online/tx/0x66661fba74acf3446a66855a296b512a72e3120045416cf5e311b49db2a1333) · [Starkscan](https://sepolia.starkscan.co/tx/0x66661fba74acf3446a66855a296b512a72e3120045416cf5e311b49db2a1333) |
| deploy MockERC20 | `0x561f5f2206ae3977ea9af090bf9ecfdc99f844a273f73e9a8fbe35cdcb32e99` | [Voyager](https://sepolia.voyager.online/tx/0x561f5f2206ae3977ea9af090bf9ecfdc99f844a273f73e9a8fbe35cdcb32e99) · [Starkscan](https://sepolia.starkscan.co/tx/0x561f5f2206ae3977ea9af090bf9ecfdc99f844a273f73e9a8fbe35cdcb32e99) |
| deploy ReceiptRegistry | `0x59df7c471709ab499759fad14ca23fc945d7be423e99c5d46e359ae516e3912` | [Voyager](https://sepolia.voyager.online/tx/0x59df7c471709ab499759fad14ca23fc945d7be423e99c5d46e359ae516e3912) · [Starkscan](https://sepolia.starkscan.co/tx/0x59df7c471709ab499759fad14ca23fc945d7be423e99c5d46e359ae516e3912) |
| deploy ReceiptGate | `0x7366959360256e4299d07bb6e834b24c97fd31bf9133904a8fe47866cf3877f` | [Voyager](https://sepolia.voyager.online/tx/0x7366959360256e4299d07bb6e834b24c97fd31bf9133904a8fe47866cf3877f) · [Starkscan](https://sepolia.starkscan.co/tx/0x7366959360256e4299d07bb6e834b24c97fd31bf9133904a8fe47866cf3877f) |
| set gate | `0x550c4cd60936e647652bfa155cf512558081c98ba17b737db77b2e57e7d4287` | [Voyager](https://sepolia.voyager.online/tx/0x550c4cd60936e647652bfa155cf512558081c98ba17b737db77b2e57e7d4287) · [Starkscan](https://sepolia.starkscan.co/tx/0x550c4cd60936e647652bfa155cf512558081c98ba17b737db77b2e57e7d4287) |
| approve | `0x420f784fffdbfd42e7bb41624a1c6fe5d34986afd34b0a11476e9607ad908d6` | [Voyager](https://sepolia.voyager.online/tx/0x420f784fffdbfd42e7bb41624a1c6fe5d34986afd34b0a11476e9607ad908d6) · [Starkscan](https://sepolia.starkscan.co/tx/0x420f784fffdbfd42e7bb41624a1c6fe5d34986afd34b0a11476e9607ad908d6) |
| record 0x5ec0de01 | `0x1759ea5246c73729dd1debf6cc3b40a0a0b26d4b2f2f00038af8918c41bdf73` | [Voyager](https://sepolia.voyager.online/tx/0x1759ea5246c73729dd1debf6cc3b40a0a0b26d4b2f2f00038af8918c41bdf73) · [Starkscan](https://sepolia.starkscan.co/tx/0x1759ea5246c73729dd1debf6cc3b40a0a0b26d4b2f2f00038af8918c41bdf73) |
| record 0x5ec0de02 | `0x233f924190915b676a57861d90a2bf728539d5c7b731e991a55da5ef36a2b90` | [Voyager](https://sepolia.voyager.online/tx/0x233f924190915b676a57861d90a2bf728539d5c7b731e991a55da5ef36a2b90) · [Starkscan](https://sepolia.starkscan.co/tx/0x233f924190915b676a57861d90a2bf728539d5c7b731e991a55da5ef36a2b90) |
| record 0x5ec0de03 | `0x47fd5081aae5fdc02b063ec4f423078878fa57fc155b020e9575aacb59aa4d9` | [Voyager](https://sepolia.voyager.online/tx/0x47fd5081aae5fdc02b063ec4f423078878fa57fc155b020e9575aacb59aa4d9) · [Starkscan](https://sepolia.starkscan.co/tx/0x47fd5081aae5fdc02b063ec4f423078878fa57fc155b020e9575aacb59aa4d9) |

The three classes were declared by the same deployer in two earlier attempts of this script (the first attempt stopped on a public-RPC `Internal error`, the second on a resource-bounds encoding bug in the script, since fixed); `declareIfNot` then reused them. The second attempt also left an earlier, unused set of the three contracts (MockERC20 `0xb505e097…`, registry `0x48ded9c2…`, gate `0x614264ac…`); the addresses above are the canonical run. Each class page above links its declare transaction.

## 4-case demo on Sepolia

Refusal cases are sent with fixed resource bounds (no fee estimation), so they are **included on-chain as REVERTED** transactions with the reason in the receipt. They cost a small fee in test STRK and move **0 mUSD**.

| Case | Off-chain pre-verdict (verification-core) | `validate_payment` | On-chain result | Payer mUSD | Merchant mUSD | Tx |
|---|---|---|---|---|---|---|
| happy path | PASS | PASS | EXECUTED | 5.000000→4.000000 | 0.000000→1.000000 | [Voyager](https://sepolia.voyager.online/tx/0x732a2436700c4459b9a6375e81cbd42fb8c4c993ccd17e1c5ee5788583a57ec) · [Starkscan](https://sepolia.starkscan.co/tx/0x732a2436700c4459b9a6375e81cbd42fb8c4c993ccd17e1c5ee5788583a57ec) |
| amount +1 minor unit | BLOCK(AMOUNT_MISMATCH) | AMOUNT_MISMATCH | REVERTED AMOUNT_MISMATCH | 4.000000→4.000000 | 1.000000→1.000000 | [Voyager](https://sepolia.voyager.online/tx/0x6f7c8a5b2acee853bfc96f998daacad2e7d4b2dff1e33ba4c5dabdb7032239f) · [Starkscan](https://sepolia.starkscan.co/tx/0x6f7c8a5b2acee853bfc96f998daacad2e7d4b2dff1e33ba4c5dabdb7032239f) |
| expired | BLOCK(RECEIPT_EXPIRED) | RECEIPT_EXPIRED | REVERTED RECEIPT_EXPIRED | 4.000000→4.000000 | 1.000000→1.000000 | [Voyager](https://sepolia.voyager.online/tx/0x17ab0193ebd4ec2158f9f92d6c7c215360e67d9f4cedfe5a2e7d28cb5210f4a) · [Starkscan](https://sepolia.starkscan.co/tx/0x17ab0193ebd4ec2158f9f92d6c7c215360e67d9f4cedfe5a2e7d28cb5210f4a) |
| reused receipt | BLOCK(RECEIPT_USED) | RECEIPT_USED | REVERTED RECEIPT_USED | 4.000000→4.000000 | 1.000000→1.000000 | [Voyager](https://sepolia.voyager.online/tx/0x729c25a4cceaf7e7bd24c66c2057b84e246a41acc1490d171318b59d5511381) · [Starkscan](https://sepolia.starkscan.co/tx/0x729c25a4cceaf7e7bd24c66c2057b84e246a41acc1490d171318b59d5511381) |

Totals: payer 5.000000 → 4.000000 mUSD, merchant 0.000000 → 1.000000 mUSD: exactly one 1.000000 transfer. Off-chain and on-chain verdicts agree on all 4 cases. Receipt status checked with `starknet_getTransactionReceipt`: happy path `SUCCEEDED`; the other three `REVERTED` with `AMOUNT_MISMATCH`, `RECEIPT_EXPIRED`, `RECEIPT_USED`.

Full console output: [`sepolia-demo-output.txt`](sepolia-demo-output.txt). Machine-readable hashes: [`sepolia-run.json`](sepolia-run.json).

## Reproduce

```bash
cd contracts && scarb build
# env file kept OUTSIDE the repo, chmod 600: SEPOLIA_RPC, DEPLOYER_ADDRESS, DEPLOYER_PRIVATE_KEY,
# DEPLOYER_PUBLIC_KEY, OZ_CLASS_HASH, MERCHANT_ADDRESS
set -a; . /path/outside/repo/.env; set +a
cd scripts && npm i && npm run demo -- --network sepolia
```

Without `--network sepolia` the script stays devnet-only and refuses any non-localhost RPC. With it, it checks the chain id is `SN_SEPOLIA` and refuses anything else (no mainnet path).

## What this is not

- Not a full account-abstraction account: the receipt check sits in `ReceiptGate`, not yet in an account's `__validate__`/`__execute__`.
- Not a real stablecoin: `MockERC20` test token only.
- Not audited. Single trusted registrar (the owner); receipts are not signed attestations yet.
