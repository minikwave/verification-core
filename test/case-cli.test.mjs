import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readFileSync, writeFileSync, mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {caseLine, checkCase} from "@minikwave/verification-core/case";

// This test is also copied to a separate npm consumer. Resolve only public
// exports and the files the installation instructions tell a user to run.
const command = fileURLToPath(import.meta.resolve("@minikwave/verification-core/case"));
const example = fileURLToPath(new URL("../examples/receipt-case.json",
  import.meta.resolve("@minikwave/verification-core")));
const run = (...args) => spawnSync(process.execPath, [command, ...args],
  {encoding:"utf8", timeout:30000});
function fixture(t, bytes) {
  const dir = mkdtempSync(join(tmpdir(), "vc receipt "));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const file = join(dir, "private export.json");
  writeFileSync(file, bytes);
  return file;
}

test("public ESM entry accepts raw bytes and matches the pinned download", () => {
  const bytes = readFileSync(example);
  assert.equal(bytes.toString("utf8"), caseLine("bound-fallback"));
  assert.equal(checkCase(new Uint8Array(bytes)), "bound-fallback");
  assert.throws(() => checkCase(bytes.toString("utf8")), /Invalid case file/);
  assert.throws(() => checkCase(Buffer.from("private input")), /^Error: Invalid case file$/);
});

test("a match can still mean stop under receipt-only", () => {
  const {status, stdout, stderr} = run(example);
  assert.equal(status, 0);
  assert.equal(stderr, "");
  assert.match(stdout, /SYNTHETIC_CASE_MATCH bound-fallback/);
  assert.match(stdout, /receipt-only stop \(amount\)/);
  assert.match(stdout, /receipt-or-payment continue/);
});

test("JSON preserves every attempt without granting authority", t => {
  const bytes = caseLine("fallback-retry-and-reuse");
  const {status, stdout} = run("--json", fixture(t, bytes));
  assert.equal(status, 0);
  assert.deepEqual(JSON.parse(stdout), {
    schema:"verification-core/case-check-v1", matched:true, synthetic:true,
    id:"fallback-retry-and-reuse", policies:JSON.parse(bytes).policies,
    canExecute:false, externalAdoption:false
  });
});

test("mismatched, incomplete and oversized files fail without echoing input", t => {
  const line = caseLine("bound-fallback");
  for (const bytes of [line.replace("false","true"), line.replace("{", '{"id":"private",'),
    line.trim(), Buffer.alloc(16385), "private input"]) {
    const file = fixture(t, bytes);
    const {status, stdout, stderr} = run("--json", file);
    assert.equal(status, 1);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), {
      schema:"verification-core/case-check-v1", matched:false,
      canExecute:false, externalAdoption:false
    });
  }
});

test("rejects bad arguments and directories and prints standalone help", () => {
  for (const args of [[],["--json"],[example, example],[tmpdir()],["--unexpected"]]) {
    assert.equal(run(...args).status, 1);
  }
  const help = run("--help");
  assert.equal(help.status, 0);
  assert.match(help.stdout, /verification-case/);
});
