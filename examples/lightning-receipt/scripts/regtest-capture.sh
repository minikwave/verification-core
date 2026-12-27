#!/usr/bin/env bash
# How vectors/regtest.v0.json was captured. Local only, REGTEST ONLY:
# no mainnet/testnet, no real funds. Re-running creates new throwaway node keys
# and new invoices, so it writes to $RT/capture/ and does NOT overwrite the
# committed vectors.
#
#   bash scripts/regtest-capture.sh            # needs curl, tar, sha256sum, python3
#
# Binaries: official releases, sha256 checked against the release manifests.
set -euo pipefail
RT=${RT:-/tmp/ln-regtest}
BTC_V=${BTC_V:-32.1}
LND_V=${LND_V:-v0.22.0-beta}
case "$(uname -m)" in x86_64|amd64) BA=x86_64-linux-gnu; LA=linux-amd64 ;; aarch64|arm64) BA=aarch64-linux-gnu; LA=linux-arm64 ;; *) echo "unsupported arch"; exit 1 ;; esac
mkdir -p "$RT" && cd "$RT"

if [ ! -x "bitcoin-$BTC_V/bin/bitcoind" ]; then
  curl -sfLO "https://bitcoincore.org/bin/bitcoin-core-$BTC_V/bitcoin-$BTC_V-$BA.tar.gz"
  curl -sfL "https://bitcoincore.org/bin/bitcoin-core-$BTC_V/SHA256SUMS" | grep " bitcoin-$BTC_V-$BA.tar.gz\$" | sha256sum -c -
  tar xzf "bitcoin-$BTC_V-$BA.tar.gz"
fi
if [ ! -x "lnd-$LA-$LND_V/lnd" ]; then
  curl -sfLO "https://github.com/lightningnetwork/lnd/releases/download/$LND_V/lnd-$LA-$LND_V.tar.gz"
  curl -sfL "https://github.com/lightningnetwork/lnd/releases/download/$LND_V/manifest-$LND_V.txt" | grep " lnd-$LA-$LND_V.tar.gz\$" | sha256sum -c -
  tar xzf "lnd-$LA-$LND_V.tar.gz"
fi

mkdir -p btc capture
cat > btc/bitcoin.conf <<CONF
regtest=1
server=1
fallbackfee=0.0002
[regtest]
rpcuser=rt
rpcpassword=rt
rpcport=18443
port=18444
zmqpubrawblock=tcp://127.0.0.1:28332
zmqpubrawtx=tcp://127.0.0.1:28333
CONF
BC="bitcoin-$BTC_V/bin/bitcoin-cli -datadir=$RT/btc"
"bitcoin-$BTC_V/bin/bitcoind" -datadir="$RT/btc" -daemon
sleep 4

P=0
for n in alice bob; do
  P=$((P+1)); mkdir -p $n
  cat > $n/lnd.conf <<CONF
[Application Options]
noseedbackup=1
listen=127.0.0.1:973$P
rpclisten=127.0.0.1:1000$P
restlisten=127.0.0.1:808$P
alias=$n
[Bitcoin]
bitcoin.regtest=1
bitcoin.node=bitcoind
[Bitcoind]
bitcoind.rpchost=127.0.0.1:18443
bitcoind.rpcuser=rt
bitcoind.rpcpass=rt
bitcoind.zmqpubrawblock=tcp://127.0.0.1:28332
bitcoind.zmqpubrawtx=tcp://127.0.0.1:28333
CONF
  setsid nohup "lnd-$LA-$LND_V/lnd" --lnddir="$RT/$n" > "$RT/$n.log" 2>&1 < /dev/null &
done
sleep 12
A="lnd-$LA-$LND_V/lncli -n regtest --lnddir=$RT/alice --rpcserver=127.0.0.1:10001"
B="lnd-$LA-$LND_V/lncli -n regtest --lnddir=$RT/bob --rpcserver=127.0.0.1:10002"
j() { python3 -c "import json,sys;print(json.load(sys.stdin)$1)"; }

addr=$($A newaddress p2wkh | j '["address"]')
$BC generatetoaddress 101 "$addr" >/dev/null; sleep 6
BOB=$($B getinfo | j '["identity_pubkey"]')
$A connect "$BOB@127.0.0.1:9732"; sleep 2
$A openchannel --node_key="$BOB" --local_amt=1000000
$BC generatetoaddress 6 "$addr" >/dev/null; sleep 8

$B addinvoice --amt 1000 --memo "regtest receipt 1000 sat" --expiry 3600 > capture/inv1.json
$B addinvoice --memo "regtest amountless" --expiry 3600 > capture/inv2.json
$B addinvoice --amt 500 --description_hash "$(printf 'regtest description hash body' | sha256sum | cut -d' ' -f1)" --expiry 86400 > capture/inv3.json
$A payinvoice --force --json "$(j '["payment_request"]' < capture/inv1.json)" > capture/pay1.json
$A payinvoice --force --json --amt 2100 "$(j '["payment_request"]' < capture/inv2.json)" > capture/pay2.json
$A payinvoice --force --json "$(j '["payment_request"]' < capture/inv3.json)" > capture/pay3.json
for i in 1 2 3; do $B lookupinvoice "$(j '["r_hash"]' < capture/inv$i.json)" > capture/look$i.json; done
$A getinfo > capture/alice.json; $B getinfo > capture/bob.json
echo "captured to $RT/capture (invoice = inv*.payment_request, preimage = pay*.payment_preimage, settle time = look*.settle_date)"
echo "stop: $BC stop; then kill the two lnd processes (ps -eo pid,comm | awk '\$2==\"lnd\"{print \$1}' | xargs kill)"
