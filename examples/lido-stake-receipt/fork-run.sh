#!/usr/bin/env bash
# Reproduce the fork fixture. Needs Foundry (anvil, cast) and a free public RPC.
# Every state change happens ONLY on the local anvil fork: no keys, no funds,
# nothing is broadcast to mainnet. The default anvil account is impersonated
# on the fork to stake 1 ETH and request a 0.5 stETH withdrawal.
set -euo pipefail
RPC_UPSTREAM="${RPC_UPSTREAM:-https://ethereum-rpc.publicnode.com}"
FORK_BLOCK="${FORK_BLOCK:-26721656}"
PORT="${PORT:-8546}"
R="http://127.0.0.1:$PORT"
ST=0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84
WQ=0x889edC2eDab5f40e902b864aD4d7AdE8E412F9B1
U=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266   # anvil default account, exists only on the fork
CLAIMED_TX=0x4b7d6f58eb44463d016fa7b28ccb83c6cf2b91bf0bcf5c763476aab6c211b2ef  # real mainnet claim, block 26717868
CLAIMED_ID=142737
DIR="$(cd "$(dirname "$0")" && pwd)"

anvil --fork-url "$RPC_UPSTREAM" --fork-block-number "$FORK_BLOCK" --port "$PORT" --silent &
ANVIL=$!; trap 'kill $ANVIL' EXIT
for _ in $(seq 30); do cast block-number --rpc-url "$R" >/dev/null 2>&1 && break; sleep 1; done
cast rpc anvil_impersonateAccount "$U" --rpc-url "$R" >/dev/null
send() { cast send --from "$U" --unlocked --rpc-url "$R" --json "$@" | jq -r .transactionHash; }
STAKE=$(send "$ST" "submit(address)" 0x0000000000000000000000000000000000000000 --value 1ether)
send "$ST" "approve(address,uint256)" "$WQ" 500000000000000000 >/dev/null
REQ=$(send "$WQ" "requestWithdrawals(uint256[],address)" "[500000000000000000]" "$U")
REQ_ID=$(cast receipt "$REQ" --rpc-url "$R" --json | jq -r --arg t 0xf0cb471f23fb74ea44b8252eb1881a2dca546288d9f6e90d1a0e82fe0ed342ab '.logs[]|select(.topics[0]==$t)|.topics[1]' | cast to-dec)
node "$DIR/capture.mjs" "$R" "anvil fork of mainnet @ $FORK_BLOCK" --tx "$STAKE" --tx "$REQ" --status "$REQ_ID" > "$DIR/fixtures/fork-stake-and-request.json"
node "$DIR/capture.mjs" "$RPC_UPSTREAM" "mainnet public RPC" --tx "$CLAIMED_TX" --status "$CLAIMED_ID" > "$DIR/fixtures/mainnet-claimed.json"
echo "stake=$STAKE request=$REQ requestId=$REQ_ID"
