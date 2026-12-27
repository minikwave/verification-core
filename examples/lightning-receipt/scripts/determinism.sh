#!/usr/bin/env bash
# Reproduces DETERMINISM.md. Local only: no hosted CI.
#
#   cd examples/lightning-receipt && npm ci && bash scripts/determinism.sh
#
# 1. Runs `npm run vectors` twice and checks the regenerated vector file is
#    byte-identical to the committed one both times.
# 2. Runs the example's check suite twice (TAP, duration lines stripped) and
#    checks the two outputs are byte-identical.
# 3. Downloads official Node.js tarballs from nodejs.org/dist (SHASUMS256
#    verified), then on each version runs the check suite and dumps the
#    verdicts of all vectors as JSON (scripts/verdicts.mjs). The verdict
#    sha256 must be the same on every version, and the vector file
#    regenerated on each version must equal the committed one.
#
# Env: NODE_VERSIONS (default "20.20.2 22.24.0 24.24.0"),
#      NODE_ARCH (default: x64 or arm64 from uname -m),
#      CACHE (default /tmp/ln-determinism).
set -euo pipefail
cd "$(dirname "$0")/.."

NODE_VERSIONS=${NODE_VERSIONS:-"20.20.2 22.24.0 24.24.0"}
case "$(uname -m)" in x86_64|amd64) def_arch=x64 ;; aarch64|arm64) def_arch=arm64 ;; *) def_arch=x64 ;; esac
NODE_ARCH=${NODE_ARCH:-$def_arch}
CACHE=${CACHE:-/tmp/ln-determinism}
mkdir -p "$CACHE"
fail=0
sha() { sha256sum | cut -d' ' -f1; }
suite() { "$1" --test --test-reporter=tap ./*.check.mjs 2>&1 | grep -v 'duration_ms'; }

echo "## Same-machine repeat ($(node -v), $(uname -s)-$(uname -m))"
committed=$(git show HEAD:./vectors/bolt11.v0.json 2>/dev/null | sha || sha < vectors/bolt11.v0.json)
for i in 1 2; do
  npm run --silent vectors >/dev/null
  h=$(sha < vectors/bolt11.v0.json)
  echo "vectors run $i: $h"
  [ "$h" = "$committed" ] || { echo "  MISMATCH vs committed $committed"; fail=1; }
done
s1=$(suite node | sha); s2=$(suite node | sha)
echo "check suite run 1: $s1"
echo "check suite run 2: $s2"
[ "$s1" = "$s2" ] || { echo "  MISMATCH"; fail=1; }

echo
echo "## Node.js matrix (linux-$NODE_ARCH, official nodejs.org/dist tarballs)"
echo
echo "| Node.js | tests | pass | fail | regenerated vectors sha256 | verdicts JSON sha256 |"
echo "|---|---|---|---|---|---|"
ref=""
for v in $NODE_VERSIONS; do
  name="node-v$v-linux-$NODE_ARCH"
  if [ ! -x "$CACHE/$name/bin/node" ]; then
    ( cd "$CACHE"
      curl -sfO "https://nodejs.org/dist/v$v/$name.tar.gz"
      curl -sf "https://nodejs.org/dist/v$v/SHASUMS256.txt" | grep " $name.tar.gz\$" | sha256sum -c - >/dev/null
      tar xzf "$name.tar.gz" )
  fi
  bin="$CACHE/$name/bin/node"
  out=$(suite "$bin")
  tests=$(printf '%s\n' "$out" | sed -n 's/^# tests //p')
  pass=$(printf '%s\n' "$out" | sed -n 's/^# pass //p')
  nfail=$(printf '%s\n' "$out" | sed -n 's/^# fail //p')
  "$bin" gen-vectors.mjs >/dev/null
  gh=$(sha < vectors/bolt11.v0.json)
  [ "$gh" = "$committed" ] || fail=1
  vh=$("$bin" scripts/verdicts.mjs | sha)
  echo "| $("$bin" -v) | $tests | $pass | $nfail | \`$gh\` | \`$vh\` |"
  [ "$nfail" = "0" ] || fail=1
  if [ -z "$ref" ]; then ref=$vh; elif [ "$vh" != "$ref" ]; then fail=1; fi
done
echo
if [ $fail -eq 0 ]; then echo "RESULT: deterministic (all hashes match, 0 failures)"; else echo "RESULT: MISMATCH or failures"; fi
exit $fail
