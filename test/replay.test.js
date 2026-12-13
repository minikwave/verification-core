import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { replay } from "../examples/replay.mjs";

const cli=fileURLToPath(new URL("../examples/replay.mjs",import.meta.url));

test("two repeatable policies separate diagnostic differences from continuation",()=>{
  const a=replay();
  assert.deepEqual(a,replay());
  assert.equal(a.cases.length,52);
  assert.equal(a.evaluations,104);
  assert.equal(a.differences.length,7);
  assert.deepEqual(a.continuationChanges,["payment-fallback","bound-fallback","fallback-retry-and-reuse"]);
  assert.equal(JSON.stringify(a).includes("transactionId\":"),false);
});

test("offline verification recomputes the entire report and rejects changed claims",()=>{
  const cwd=mkdtempSync(join(tmpdir(),"vc-cli-"));
  try {
    const report=JSON.parse(execFileSync(process.execPath,[cli,"--json"],{cwd,encoding:"utf8"}));
    const file=join(cwd,"proof.json");
    const verify=data=>{
      writeFileSync(file,JSON.stringify(data));
      return spawnSync(process.execPath,[cli,"--verify",file],{cwd,encoding:"utf8"});
    };
    assert.equal(verify(report).status,0);
    for (const change of [p=>p.cases.pop(), p=>p.hashes={}, p=>p.synthetic=false,
        p=>p.cases[0].decisions["receipt-only"][0].mayContinue=false, p=>p.note="do-not-echo",
        p=>p.cases.reverse(),p=>p.continuationChanges=[]]){
      const altered=structuredClone(report);
      change(altered);
      const check=verify(altered);
      assert.equal(check.status,1);
      assert.doesNotMatch(check.stdout+check.stderr,/do-not-echo|REPLAY_PASS/);
    }
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});
