// Source checkout only. Never collect service variables, database rows or runner logs.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { replay } from "../examples/replay.mjs";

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
    if (mode === "emit" && file === undefined) {
      console.log("REPLAY_JSON " + summary(revision));
    } else if (mode === "check" && file && !rest.length) {
      const info = statSync(file);
      if (!info.isFile() || info.size > 1024 || !check(revision, readFileSync(file, "utf8")))
        throw Error("Different replay");
      console.log("SYNTHETIC_REPLAY_MATCH. Verify runner identity and deployment status separately.");
    } else throw Error("Unknown mode");
  } catch {
    console.error("Check the trusted full SHA, checkout and single compact UTF-8 summary line.");
    process.exitCode = 1;
  }
}
