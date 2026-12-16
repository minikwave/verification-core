import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { replay } from "../examples/replay.mjs";
import { caseLine,checkCase } from "../scripts/check-case.mjs";

test("post-capture v1 matches the public v0.1.0 and v0.2.0 replay records",()=>{
  const result=replay();
  const bytes=JSON.stringify(result,null,2)+"\n";
  // Both release assets have this SHA-256. Do not regenerate it with a new runner.
  assert.equal(createHash("sha256").update(bytes).digest("hex"),
    "e4bce0eaa4acd47e2d62a849fa3b8533062768aa627a868d9e2f0da66001ec21");
  assert.equal(result.evaluations,104);
  assert.equal(result.cases.length,52);
  for(const {id} of result.cases){
    const bytes=Buffer.from(caseLine(id));
    assert.equal(checkCase(bytes),id);
    assert.throws(()=>checkCase(Buffer.from(bytes.toString().replace("/case-v1","/case-v2"))));
  }
});

test("the v0.2.0 example remains an exact case-v1 download",()=>{
  const bytes=readFileSync(new URL("../examples/receipt-case.json",import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"),
    "6afa2bfeb41857e025058018efe9f2d071c2714a17d5756466bd9c5666513282");
  assert.equal(checkCase(bytes),"bound-fallback");
});
