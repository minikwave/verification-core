// Recompute a portable, synthetic-only report from the current package.
// Never read credentials, provider records, or the local recovery database.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { createCaptureLedger, decideCapture } from "@minikwave/verification-core";

const root = new URL("../", import.meta.url);
const read = name => readFileSync(new URL(name, root), "utf8").replaceAll("\r\n", "\n");
const sha = data => createHash("sha256").update(data).digest("hex");
const suite = "conformance/post-capture-v1/";
const sources = ["cases.json", "binding-cases.json", "reuse-cases.json", "policy-overrides.json"];
const policies = ["receipt-only", "receipt-or-payment"];

export function inspectPolicy(input, policy) {
  if (!input.attempts) return [decideCapture(input, "USD", policy)];
  const ledger = createCaptureLedger();
  return input.attempts.map(({ capture, operationId, nowMs, maxAgeMs }) =>
    decideCapture(capture, "USD", policy, { operationId, nowMs, maxAgeMs, ledger }));
}

export function replay() {
  const bytes = sources.map(name => read(suite + name));
  const [amount, binding, reuse, overrides] = bytes.map(s => JSON.parse(s));
  const suites = [amount, binding, reuse];
  const seen = new Set();
  const cases = [];
  for (const [i, group] of suites.entries()) {
    if (group.currency !== "USD" || group.cases.length !== [16,16,20][i])
      throw Error("Invalid suite");
    for (const { id, input, expected } of group.cases) {
      if (!id || seen.has(id)) throw Error("Duplicate or missing case");
      seen.add(id);
      const decisions = {};
      for (const policy of policies) {
        const wanted = overrides[policy][id] ?? expected;
        const actual = inspectPolicy(input, policy);
        if (!isDeepStrictEqual(actual, wanted.attempts ?? [wanted]))
          throw Error("Mismatch in " + policy + " / " + id);
        decisions[policy] = actual;
      }
      cases.push({id, decisions});
    }
  }
  const differences = cases.filter(({decisions:d}) =>
    !isDeepStrictEqual(d[policies[0]], d[policies[1]])).map(c => c.id);
  const continuationChanges = cases.filter(({decisions:d}) =>
    d[policies[0]].some((a,i) => a.mayContinue !== d[policies[1]][i].mayContinue)).map(c => c.id);
  const hashes = Object.fromEntries([...sources.map(s => suite+s), "src/index.js",
    "src/capture-use.js", "src/adjustments.js", "examples/replay.mjs"].map(p => [p,sha(read(p))]));
  return { format:"verification-core/replay-v1", synthetic:true, hashes,
    scenarios:cases.length, evaluations:cases.length * policies.length, differences,
    continuationChanges, cases };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const args = process.argv.slice(2);
    const proof = replay();
    if (args.length===1 && args[0]==="--json") {
      console.log(JSON.stringify(proof,null,2));
    } else {
      if (args.length===2 && args[0]==="--verify") {
        const data = readFileSync(args[1],"utf8").replace(/^\uFEFF/,"");
        if (!isDeepStrictEqual(JSON.parse(data),proof)) throw Error("Report differs");
      } else if (args.length) throw Error("Use --json or --verify FILE");
      console.log("REPLAY_PASS",proof.scenarios,"scenarios x 2 policies =",proof.evaluations,"evaluations");
      console.log("Any diagnostic or decision changed:",proof.differences.join(", "));
      console.log("Permission to continue changed:",proof.continuationChanges.join(", "));
      console.log("Synthetic self-check only. No external payment or independent adoption verified.");
    }
  } catch {
    console.error("Replay failed. Check the package, arguments and report against a trusted revision.");
    process.exitCode = 1;
  }
}
