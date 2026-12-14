import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {reviewFile} from "../examples/delivered-file/check.mjs";

const bytes=Buffer.alloc(150000,33);
const reference={requestId:"task-1",sha256:createHash("sha256").update(bytes).digest("hex"),bytes:bytes.length,quality:"accepted"};
async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),"delivery-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,"report.bin");
  await writeFile(file,bytes);
  return {dir,file,requestId:"task-1",acceptance:{...reference}};
}
for(const [label,change,status] of [
  ["same file",()=>{},"PASS"],
  ["different job",x=>x.requestId="other","BLOCK"],
  ["missing record",x=>delete x.acceptance,"REVIEW"],
  ["missing file",x=>x.file+=".absent","REVIEW"],
  ["directory",x=>x.file=x.dir,"BLOCK"],
  ["empty output",x=>writeFile(x.file,""),"BLOCK"],
  ["different bytes, same size",x=>writeFile(x.file,Buffer.alloc(bytes.length,34)),"BLOCK"],
  ["invalid digest",x=>x.acceptance.sha256="x","BLOCK"],
  ["wrong length",x=>x.acceptance.bytes++,"BLOCK"],
  ["missing digest",x=>delete x.acceptance.sha256,"REVIEW"],
  ["quality pending",x=>x.acceptance.quality="pending","REVIEW"],
  ["no quality review",x=>delete x.acceptance.quality,"REVIEW"],
  ["rejected",x=>x.acceptance.quality="rejected","BLOCK"],
  ["mismatch during review",x=>{x.acceptance.quality="pending";x.acceptance.bytes++},"BLOCK"],
])test("file delivery / "+label,async t=>{
  const input=await fixture(t);
  await change(input);
  const result=await reviewFile(input);
  assert.equal(result.status,status);
  assert.equal(result.canCharge,false);
  assert.equal(result.canReleaseEscrow,false);
  for(const value of [input.file,input.requestId,reference.sha256])assert.ok(!JSON.stringify(result).includes(value));
});
test("CLI status codes are stable and suppress local paths",async t=>{
  const {dir,file}=await fixture(t);
  const policy=join(dir,"acceptance.json");
  const script=fileURLToPath(new URL("../examples/delivered-file/check.mjs",import.meta.url));
  for(const [quality,status] of [["accepted",0],["pending",2],["rejected",3],[null,64]]){
    await writeFile(policy,quality?JSON.stringify({...reference,quality}):"invalid");
    const r=spawnSync(process.execPath,[script,"task-1",policy,file],{encoding:"utf8"});
    assert.equal(r.status,status);
    assert.ok(!(r.stdout+r.stderr).includes(dir));
  }
});
