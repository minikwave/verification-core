#!/bin/sh
# Railway's build fails at the first unsuccessful check. No external payment requests.
set -eu
node -e "require('node:assert')(require('node:sqlite').DatabaseSync.prototype.setAuthorizer)"
node --version
npm run build
npm run lint
npm test
npm test --prefix examples/work-receipt-review
echo "SIGNED_WORK_PASS x402 2.34.0, JWS, 11 scenarios x 2 policies"
node examples/stripe-refunds/offline.mjs
node examples/stripe-refunds/scan-check.mjs
node examples/stripe-refunds/compare-drill.mjs --fixture

consumer=$(mktemp -d)
trap 'rm -rf "$consumer"' EXIT
archive=$(npm pack --ignore-scripts --silent --pack-destination "$consumer")
npm install --prefix "$consumer" --offline --ignore-scripts --no-audit --no-fund "$consumer/$archive"
package="$consumer/node_modules/@minikwave/verification-core"
node examples/replay.mjs --json > "$consumer/checkout.json"
node "$package/examples/replay.mjs" --verify "$consumer/checkout.json"
node "$package/examples/replay.mjs" --json > "$consumer/packed.json"
cmp "$consumer/checkout.json" "$consumer/packed.json"
echo "PACKED_REPLAY_PASS 52x2 exact reports"
cp test/case-cli.test.mjs "$consumer/"
node --test "$consumer/case-cli.test.mjs"
"$consumer/node_modules/.bin/verification-case" --json "$package/examples/receipt-case.json" > "$consumer/case-result.json"
node --input-type=module -e '
  import {readFileSync} from "node:fs";
  const r = JSON.parse(readFileSync(process.argv[1], "utf8"));
  if (!r.matched || r.id !== "bound-fallback" || r.canExecute !== false) throw Error("installed CLI mismatch");
' "$consumer/case-result.json"
echo "PACKED_CASE_PASS public import, example, npm executable and negative controls"
# Test declarations from the archive in an isolated ESM project.
node "$package/examples/stripe-refunds/partial-test.mjs"
echo "INSTALLED_PARTIAL_PASS"
cp test/consumer.mts "$consumer/"
(
  cd "$consumer"
  tsc --strict --target ES2022 --module NodeNext consumer.mts
  node consumer.mjs
  tar -tzf "$archive" | LC_ALL=C sort > files.txt
  node -e 'const fs = require("node:fs")
    const files = fs.readFileSync("files.txt", "utf8").trim().split("\n")
    require("node:assert").deepStrictEqual(files, fs.readFileSync(process.argv[1], "utf8").trim().split("\n"))
    console.log("PACK PASS", files.length, "files")' "$OLDPWD/test/pack-list.txt"
  sha256sum "$archive"
)
mkdir -p "$consumer/test" "$consumer/fixtures" "$consumer/conformance"
for suite in sqlite recovery reconciliation permissions session-approval refund-watch; do
  cp "test/$suite.test.js" "$consumer/test/$suite.test.mjs"
done
cp fixtures/*.mjs "$consumer/fixtures/"
cp -R "$package/conformance/post-capture-v1" "$consumer/conformance/"
node --test "$consumer"/test/*.test.mjs
cp examples/stripe-refunds/race.mjs "$consumer/race.mjs"
node "$consumer/race.mjs"
mkdir -p "$consumer/approval"
cp examples/stripe-refunds/recover-copy.mjs examples/stripe-refunds/quarantine-drill.mjs examples/stripe-refunds/approval-drill.mjs examples/stripe-refunds/snapshot.mjs examples/stripe-refunds/journal.mjs "$consumer/approval/"
node "$consumer/approval/quarantine-drill.mjs"
node "$consumer/approval/recover-copy.mjs"
node "$consumer/approval/approval-drill.mjs"
echo "REFUND_WATCH_PASS installed 24h, 30d, partial, conflict, rollback, replay, late failure"
# Reopen the packaged ledger at every step. Workers resolve the installed package too.
cp test/adjustments.test.js "$consumer/test/adjustments.test.mjs"
cp -R "$package/conformance/order-adjustment-v1" "$consumer/conformance/"
(cd "$consumer" && node --test test/adjustments.test.mjs)
# Run the TypeScript reference outside node_modules.
kit="$consumer/conformance/post-capture-v1"
python3 test/conformance_report.py
python3 -B test/python_admission.py
python3 -I -B test/adapter_profile.py "$@"
for policy in receipt-or-payment receipt-only; do
  python3 "$kit/check.py" --suite all --policy "$policy" --report "$consumer/installed-$policy.json" -- node "$package/examples/post-capture.mjs"
  python3 "$kit/check.py" --suite all --policy "$policy" --report "$consumer/reference-$policy.json" -- node "$kit/reference-cli.mjs"
  python3 "$kit/check.py" --suite all --policy "$policy" --report "$consumer/python-$policy.json" -- python3 "$kit/adapter.py"
  python3 "$kit/compare_reports.py" --policy "$policy" "$consumer/installed-$policy.json" "$consumer/python-$policy.json"
  python3 test/compare_reports.py "$kit" "$consumer/reference-$policy.json" "$policy"
  cmp "$consumer/python-$policy.json" "$consumer/reference-$policy.json"
  cmp "$consumer/installed-$policy.json" "$consumer/reference-$policy.json"
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert d["total"]==d["passed"]==52 and d["failed"]==0; print("REPORT PASS", d["policy"], d["passed"], "cases, installed = TypeScript = Python")' "$consumer/installed-$policy.json"
done

python3 -B test/replay_case.py "$kit" "$consumer/installed-receipt-only.json"
python3 -B test/review_pair.py "$kit" "$consumer/installed-receipt-only.json" "$consumer/installed-receipt-or-payment.json"
for adapter in reference python; do
  python3 -B "$kit/review_pair.py" "$consumer/$adapter-receipt-only.json" "$consumer/$adapter-receipt-or-payment.json" > "$consumer/$adapter-pair.json"
done
cmp "$consumer/reference-pair.json" "$consumer/python-pair.json"

# Optional source-checkout exercise with an explicitly supplied local binary.
if [ "$#" -eq 1 ]; then
  python3 -I -B examples/check_adapter.py --output "$consumer/go" -- "$1"
  for policy in receipt-only receipt-or-payment; do
    cmp "$consumer/installed-$policy.json" "$consumer/go/$policy.json"
  done
  cmp "$consumer/reference-pair.json" "$consumer/go/pair.json"
  echo "GO REPORT PASS 104 decisions, installed = TypeScript = Python = Go"
  python3 -I -B test/go_adapter.py "$1"
fi

# Use real local sign-ins with synthetic payments. Never run --stripe here.
node examples/identity/verify.mjs > "$consumer/auth.json"
node -e 'const a = require(process.argv[1])
  require("node:assert").deepStrictEqual(
    [a.provider, a.identity, a.cases.length, a.captures, a.duplicates, a.missing],
    ["synthetic", "Better Auth", 5, 5, 0, 0])
  console.log("Better Auth scenarios passed:", a.cases.map(c => c.scenario).join(", "))' "$consumer/auth.json"
echo "verification-core checks passed"
