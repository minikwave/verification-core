import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { caseLine } from "../scripts/check-case.mjs";
import { replay } from "../examples/replay.mjs";
import { summary } from "../scripts/railway-proof.mjs";
import { exportReplay, inputs } from "../scripts/export-replay.mjs";

test("portable replay matches all decisions without dependencies or databases", t => {
  const root = mkdtempSync(join(tmpdir(), "vc-portable-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "new folder");
  assert.equal(exportReplay(dir), 13);
  assert.throws(() => exportReplay(dir), { code: "EEXIST" });
  const files = readdirSync(dir, {recursive:true, withFileTypes:true}).filter(entry => entry.isFile());
  assert.equal(files.length, inputs.length + 1);
  const checksums = readFileSync(join(dir,"SHA256SUMS.txt"), "utf8").trimEnd().split("\n");
  assert.deepEqual(checksums, inputs.map(name =>
    createHash("sha256").update(readFileSync(join(dir, name))).digest("hex") + "  " + name));
  const run = (...args) => execFileSync(process.execPath, args, {cwd:dir,encoding:"utf8",stdio:["ignore","pipe","pipe"]});
  assert.deepEqual(JSON.parse(run("examples/replay.mjs", "--json")), replay());
  const caseFile = join(root, "receipt-case.json");
  writeFileSync(caseFile, caseLine("bound-fallback"));
  assert.match(run("scripts/check-case.mjs", caseFile), /SYNTHETIC_CASE_MATCH bound-fallback/);
  writeFileSync(caseFile, caseLine("bound-fallback").replace("bound-fallback", "payment-alone"));
  assert.throws(() => run("scripts/check-case.mjs", caseFile));
  const batch=join(root,"portable.json");
  const marker=run("scripts/railway-proof.mjs","matrix",batch).trim();
  assert.equal(marker,"MATRIX_SHA256 "+JSON.parse(readFileSync(batch)).sha256);
  assert.throws(()=>run("scripts/railway-proof.mjs","matrix",batch));
  const rev = "b".repeat(40);
  assert.equal(run("scripts/railway-proof.mjs", "emit", rev).trim(), "REPLAY_JSON " + summary(rev));
  writeFileSync(join(dir,"conformance/post-capture-v1/cases.json"), "{}");
  assert.throws(() => run("scripts/railway-proof.mjs", "emit", rev));
});
