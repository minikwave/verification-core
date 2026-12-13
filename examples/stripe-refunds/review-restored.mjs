// QA only. Keep real test-mode history read-only. Exercise the approval boundary
// on a copy, without any current external evidence, credentials or transfer path.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqliteRefundWatch, openSqlitePayoutReview } from "@minikwave/verification-core/sqlite";
import { snapshot } from "./snapshot.mjs";

const log = data => console.log("WATCH",JSON.stringify(data));
async function check() {
  const scope=process.argv[3];
  assert.equal(process.argv[2],"--approval");
  assert.match(scope,/^[a-z0-9][a-z0-9-]{0,31}$/);
  assert.equal(process.env.RAILWAY_VOLUME_MOUNT_PATH,"/data");
  process.setgroups([]);
  process.setgid(65534);
  process.setuid(65534);
  process.umask(0o077);
  const root="/data/verification-stripe-"+scope;
  assert.ok(!existsSync(root+"/temporary.bin"));
  const dir=mkdtempSync(join(tmpdir(),"payout-")), image=join(dir,"saved"), copy=join(dir,"candidate");
  const handles=[];
  try {
    const sha = await snapshot(root+"/work.sqlite",image);
    assert.equal(await snapshot(image,copy,sha),sha);
    const db = new DatabaseSync(copy, {readOnly:true});
    handles.push(db);
    const saved = db.prepare("SELECT digest FROM experiment").get().digest;
    const watch=openSqliteRefundWatch(copy);
    handles.push(watch);
    const entries=watch.entries(), cases=watch.sweep();
    const content=createHash("sha256").update(JSON.stringify([entries,cases,watch.history()])).digest("hex").slice(0,20);
    assert.equal(content,saved);
    assert.equal(cases.length,2);
    const [failed,pending,unknown,lost]=watch.jobs();
    assert.deepEqual([failed.status,pending.status,unknown.status,lost.status],["failed","succeeded","unknown","succeeded"]);
    let evidenceChecks=0, claims=0;
    const review=openSqlitePayoutReview(copy,{
      epoch:"restored-qa",resolveOperator:()=>({operatorId:"qa-operator",sessionId:"session",role:"reviewer"}),
      isSessionActive:()=>true,verifyFailure:()=>{evidenceChecks++;return null;},
      claimOnce:()=>{claims++;return "unknown";},lookupPayment:()=>null,
    });
    handles.push(review);
    for (const job of [pending,unknown,lost,failed])
      assert.throws(()=>review.propose(job.input.operationId,"test","ref","case"),{code:"ERR_REVIEW_FORBIDDEN"});
    assert.equal(evidenceChecks,1);
    assert.equal(claims,0);
    assert.deepEqual(watch.sweep(),cases);
    assert.deepEqual(watch.entries(),entries);
    log({ event:"reviewCopy", integrity:true, ledger:content, copied:4, open:cases.length,
      withoutFreshProof:1, otherCasesDenied:3, instructions:0, transfers:0 });
  } finally {
    for(const db of handles.reverse()) db.close();
    rmSync(dir,{recursive:true,force:true});
  }
  await import("./approval-drill.mjs");
  log({ event:"approval", synthetic:true, externalClaims:1, recoveryInstructions:0, transfers:0 });
}
check().catch(e=>{
  log({ event:"stopped",line:e.stack?.match(/review-restored\.mjs:(\d+)/)?.[1] });
  process.exitCode=1;
});
