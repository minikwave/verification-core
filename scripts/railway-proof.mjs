// Source checkout only. Never collect service variables, database rows or runner logs.
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { replay } from "../examples/replay.mjs";


// Same closed projection as exchange/adapter.py. Every policy starts with its own ledger.
export function matrix() {
  const {cases} = replay();
  const steps = list => list.map(s=>[s.mayContinue,[...s.failedChecks].sort(),s.use ?? null]);
  const rows = cases.map(({id,decisions:d}) =>
    [id,steps(d["receipt-only"]),steps(d["receipt-or-payment"])])
    .sort(([a],[b])=>a<b?-1:a>b?1:0);
  const data = {canExecute:false,externalAdoption:false,policies:["receipt-only","receipt-or-payment"],
    rows,schema:"verification-core/decision-matrix-v1",
    suiteSha256:"76d830f353ef4f286996175a0858e84fd11d00272b53aacb9658a4759934a1e9",synthetic:true};
  const sha256 = createHash("sha256").update(JSON.stringify(data)).digest("hex");
  return {data,sha256};
}

function requireRevision(revision) {
  if (typeof revision !== "string" || !/^[0-9a-f]{40}$/.test(revision))
    throw Error("A full, trusted Git revision is required");
}

export function summary(revision) {
  if (revision !== "local") requireRevision(revision);
  const proof = replay();
  return JSON.stringify({
    schema: "verification-core/railway-replay-v1",
    revision,
    synthetic: true,
    scenarios: proof.scenarios,
    evaluations: proof.evaluations,
    replaySha256: createHash("sha256").update(JSON.stringify(proof)).digest("hex"),
    externalAdoption: false,
    canExecute: false,
  });
}

export function check(expected, line) {
  requireRevision(expected);
  // Compare the exact compact encoding. Duplicate keys and extra records are ambiguous.
  const expectedLine = summary(expected);
  // A prefix keeps Railway from splitting the JSON into structured fields.
  const raw = line.startsWith("REPLAY_JSON ") ? line.slice("REPLAY_JSON ".length) : line;
  return raw === expectedLine || raw === expectedLine + "\n" || raw === expectedLine + "\r\n";
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [mode, revision, file, ...rest] = process.argv.slice(2);
    if (mode === "matrix" && file === undefined) {
      const report = matrix();
      if (revision !== undefined) {
        if (!revision || revision.startsWith("-")) throw Error("Expected a new file");
        writeFileSync(revision, JSON.stringify(report) + "\n", {flag:"wx",mode:0o600});
      }
      console.log("MATRIX_SHA256 " + report.sha256);
    } else if (mode === "emit" && file === undefined) {
      console.log("REPLAY_JSON " + summary(revision));
    } else if (mode === "check" && file && !rest.length) {
      const info = statSync(file);
      if (!info.isFile() || info.size > 1024 || !check(revision, readFileSync(file, "utf8")))
        throw Error("Different replay");
      console.log("SYNTHETIC_REPLAY_MATCH. Verify runner identity and deployment status separately.");
    } else throw Error("Unknown mode");
  } catch {
    console.error("Use matrix [NEW_FILE], emit FULL_SHA, or check FULL_SHA SUMMARY_FILE against a trusted checkout.");
    process.exitCode = 1;
  }
}
