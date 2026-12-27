# Lido stake receipt verifier (read-only PoC)

Before a staking front-end shows a user **"staked"** or **"withdrawn"**, check the claim
against Lido's own on-chain events and get one answer from verification-core:

| Verdict | Meaning | Front-end shows |
|---|---|---|
| `PASS` | Chain evidence establishes every fact in the claim, and the proof has not backed another entry | the claim |
| `BLOCK` | Evidence contradicts the claim, or the proof is already used by another entry | nothing; alert ops |
| `REVIEW` | Evidence does not establish the claim yet (receipt missing, too few confirmations, withdrawal unfinalized) | "pending" |

The verifier is read-only: it reads receipts and `getWithdrawalStatus` through public JSON-RPC,
holds no keys, signs nothing, and never sends a transaction.

## What is checked

**Stake** (`verifyStake`), claim `{ user, ethWei, txHash, expectedShares, expectedStethWei }`:

- the receipt succeeded on chain 1 and holds exactly one stETH `Submitted`, one mint `Transfer` and one mint `TransferShares`;
- `Submitted.amount == ethWei`;
- the minted shares and stETH both went to `user`;
- shares match **exactly** (shares are the accounting unit);
- the stETH amount shown is within **2 wei** of the minted amount — Lido's documented
  [1-2 wei corner case](https://docs.lido.fi/guides/lido-tokens-integration-guide/#1-2-wei-corner-case);
- verification-core `decideCapture` binds tx hash, amount and unit, and reserves the
  `TransferShares` log as one-time evidence in a ledger.

**Withdrawal** (`verifyWithdrawal`), claim `{ user, requestId, claimTxHash, expectedEthWei }`:

- `WithdrawalQueueERC721.getWithdrawalStatus(requestId)`: unfinalized → `REVIEW`; finalized but unclaimed → `REVIEW`;
- the claim receipt holds `WithdrawalClaimed(requestId, owner, receiver, amountOfETH)` with owner and receiver equal to `user`;
- the ETH amount matches exactly;
- the evidence ID is the **request ID itself**, so one Lido withdrawal can back one "withdrawn" entry, whatever transaction is presented.

`verifyWithdrawalRequest` confirms a `WithdrawalRequested` event ("requested", never "withdrawn").

## Cases (all run in the root `npm test`)

| # | Case | Evidence | Result |
|---|---|---|---|
| 1 | Correct 1 ETH stake | fork stake tx | `PASS` (first-use) |
| 2a | stETH shown as 1.000000000000000000 / …001 while chain minted …999999 (1 wei rounding) | fork | `PASS` |
| 2b | stETH shown 3 wei away | fork | `BLOCK stethRounding` |
| 2c | shares off by 1 | fork | `BLOCK amount` |
| 3 | claim for another address | fork | `BLOCK recipient` |
| 4 | same claimed withdrawal used for a second "withdrawn" entry | mainnet claim | first `PASS`, same-op retry `PASS retry`, second op `BLOCK duplicateEvidence` |
| 5 | unfinalized request shown as "withdrawn" | fork request | request `PASS`, withdrawn `REVIEW unfinalized` |
| + | missing receipt / wrong chain / wrong ETH / wrong receiver / too few confirmations | both | `REVIEW` / `BLOCK` / `BLOCK` / `BLOCK` / `REVIEW` |

## Data sources

- `fixtures/fork-stake-and-request.json` — local **anvil fork of Ethereum mainnet at block 26721656**
  (upstream `https://ethereum-rpc.publicnode.com`). On the fork only, the default anvil account was
  impersonated to `submit` 1 ETH (tx `0xa9b122bf…cf1e`, fork block 26721657) and request a 0.5 stETH
  withdrawal (tx `0xb24085e1…65ba`, request ID 145312, fork block 26721659). Nothing was sent to mainnet.
- `fixtures/mainnet-claimed.json` — real mainnet `WithdrawalClaimed` for request **142737**,
  tx [`0x4b7d6f58…b2ef`](https://etherscan.io/tx/0x4b7d6f58eb44463d016fa7b28ccb83c6cf2b91bf0bcf5c763476aab6c211b2ef),
  block **26717868**, read through the same public RPC (status read at head 26721664: finalized, claimed).

Reproduce (needs Foundry and network): `./fork-run.sh`. Re-read any tx: `node capture.mjs <rpc> <label> --tx <hash> --status <requestId>`.
`capture.mjs` refuses any JSON-RPC method other than `eth_chainId`, `eth_blockNumber`, `eth_getBlockByNumber`, `eth_getTransactionReceipt` and `eth_call`.

## Contract addresses

From [docs.lido.fi/deployed-contracts](https://docs.lido.fi/deployed-contracts/) (Lido v4.1.0, read 2026-12-27):

- Lido / stETH: `0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84`
- wstETH: `0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0`
- WithdrawalQueueERC721: `0x889edC2eDab5f40e902b864aD4d7AdE8E412F9B1`

## Limits

- PoC: receipts are trusted as returned by the RPC. Production should read from two independent RPCs or a light client and require finality depth (`minConfirmations`).
- wstETH wrap (`Transfer` on wstETH) and referral/router contracts that call `submit` for a user are not decoded yet.
- The ledger here is in-process (`createCaptureLedger`); a service would use the SQLite ledger.
- Fork timestamps come from anvil, not mainnet.

See [docs/NEXTON-INTEGRATION.md](docs/NEXTON-INTEGRATION.md) for how a front-end such as Nexton would call this.
