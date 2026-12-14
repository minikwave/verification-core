import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {walkthrough} from "./walkthrough.mjs";
test("demo matches its public snapshot",()=>{
  const out=execFileSync(process.execPath,["demo.mjs"],{cwd:new URL(".",import.meta.url)});
  assert.deepEqual(JSON.parse(out),JSON.parse(readFileSync(new URL("./results.json",import.meta.url))));
});
test("fresh signing keys produce the same public report without any signatures",()=>{
  const rows=walkthrough();
  const repeat=execFileSync(process.execPath,["walkthrough.mjs"],{cwd:new URL(".",import.meta.url)});
  assert.deepEqual(rows,JSON.parse(repeat));
  assert.equal(rows.length,22);
  for(const {canCharge,canRefund,canReleaseEscrow} of rows)assert.deepEqual([canCharge,canRefund,canReleaseEscrow],[false,false,false]);
  assert.doesNotMatch(JSON.stringify(rows),/0x[0-9a-f]{40}|PRIVATE KEY|eyJhbG/);
});
for (const policy of ["receipt-only","receipt-or-payment"])test("two source formats / "+policy,()=>{
  const states=walkthrough().filter(x=>x.policy===policy).map(x=>x.state);
  assert.deepEqual(states,[policy==="receipt-only"?"CHECK_PAYMENT":"MATCHED","CHECK_PAYMENT","CHECK_PAYMENT",
    "CHECK_PAYMENT","RECOVER_DELIVERY","REUSE_RESULT","CHECK_PAYMENT","RECOVER_DELIVERY",
    "CHECK_SETTLEMENT","CHECK_SETTLEMENT","MATCHED"]);
});
