// Offline approval tests. The external registry here is a separate test file.
// No transfer is attempted. Production must keep its registry outside the backup.
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, appendFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqliteRefundWatch, openSqlitePayoutReview } from "@minikwave/verification-core/sqlite";
import { request } from "./journal.mjs";
import { snapshot } from "./snapshot.mjs";
import assert from "node:assert/strict";

const dir = mkdtempSync(join(tmpdir(),"approval-"));
const file=join(dir,"watch.sqlite"), image=join(dir,"image.sqlite"), clone=join(dir,"clone.sqlite");
const registry = new DatabaseSync(join(dir,"outside.sqlite"));
registry.exec("CREATE TABLE once_only(k TEXT PRIMARY KEY, binding TEXT NOT NULL) STRICT");
const order={orderId:"synthetic",transactionId:"pi_A",currency:"USD",paidMinor:"1000"};
const job=request(order,"partial",300), op=job.operationId;
const proof={ ...job.receipt, operationId:op, refundId:"re_A", status:"succeeded" };
const failure={...proof,status:"failed",reason:"declined",failureId:"txn_A"};
let now=1000000, receipt=null, eligible=true, claims=0, issueCount=0;
const users={
  maker:{operatorId:"one",sessionId:"one-1",role:"reviewer"},
  self:{operatorId:"one",sessionId:"one-2",role:"approver"},
  checker:{operatorId:"two",sessionId:"two-1",role:"approver"},
  other:{operatorId:"three",sessionId:"three-1",role:"approver"},
};
const disabled=new Set();
const authority={
  epoch:"original", clock:()=>now, resolveOperator: token=>users[token],
  isSessionActive: actor=>!disabled.has(actor.sessionId) && Object.values(users).some(u=>
    u.operatorId===actor.operatorId && u.sessionId===actor.sessionId && u.role===actor.role),
  verifyFailure: intent=>({ ...intent, amountMinor:"300", currency:"USD", transactionId:"pi_A",
    refundId:"re_A", failureId:"txn_A", destinationRef:"beneficiary-A", evidenceRef:"proof-1",
    status:"failed", eligible, verifiedAt:now }),
  claimOnce: intent=>{
    claims++;
    if (registry.prepare("INSERT OR IGNORE INTO once_only VALUES(?,?)")
      .run(intent.key,JSON.stringify(intent)).changes===1) {
      issueCount++;
      return "first";
    }
    return "existing";
  },
  lookupPayment:()=>receipt,
};
const handles=[];
function use(db) { handles.push(db); return db; }
const denied=fn=>assert.throws(fn,{code:"ERR_REVIEW_FORBIDDEN"});
const propose=api=>api.propose(op,"maker","beneficiary-A","proof-1");
try {
  const watch=use(openSqliteRefundWatch(file,{clock:()=>now,reviewAfterMs:60000}));
  assert.equal(watch.reserve(order,job),"reserved");
  const review=use(openSqlitePayoutReview(file,authority));
  now+=60000;
  watch.sweep();
  watch.claim(op,"one");
  denied(()=>propose(review));
  watch.observe(op,0,proof);
  denied(()=>propose(review));
  watch.observe(op,1,failure);
  assert.equal(watch.sweep()[0].reason,"failed");
  assert.equal(watch.sweep()[0].owner,null);
  denied(()=>propose(review));
  assert.equal(watch.claim(op,"one"),true);
  denied(()=>review.propose(op,"maker","unverified","proof-1"));
  denied(()=>review.propose(op,"checker","beneficiary-A","proof-1"));
  const no=propose(review);
  denied(()=>review.decide(no,"self","approve"));
  denied(()=>review.decide(no,"maker","approve"));
  assert.equal(review.decide(no,"checker","reject"),"rejected");
  denied(()=>review.reserve(no,"checker"));
  const expired=propose(review);
  const intent=review.review(expired,"checker");
  assert.equal(intent.amountMinor,"300");
  assert.equal(intent.currency,"USD");
  review.decide(expired,"checker","approve");
  now+=300000;
  denied(()=>review.reserve(expired,"checker"));
  const p=propose(review);
  review.decide(p,"checker","approve");
  disabled.add("one-1");
  denied(()=>review.reserve(p,"checker"));
  disabled.clear();
  disabled.add("two-1");
  denied(()=>review.reserve(p,"checker"));
  disabled.clear();
  denied(()=>review.reserve(p,"other"));
  eligible=false;
  denied(()=>review.reserve(p,"checker"));
  eligible=true;
  assert.equal(claims,0);

  // Snapshot is intentionally older than the first authorization.
  const sha=await snapshot(file,image);
  await assert.rejects(snapshot(file,image),/fresh/);
  await assert.rejects(snapshot(image,clone,"0".repeat(64)),/digest/);
  const tampered=join(dir,"tampered.sqlite");
  copyFileSync(image,tampered);
  appendFileSync(tampered,"different");
  await assert.rejects(snapshot(tampered,clone,sha),/digest/);
  const dispatch=review.reserve(p,"checker");
  assert.equal(dispatch.code,"reserved");
  assert.deepEqual(dispatch.instruction,intent);
  assert.equal(review.reserve(p,"checker").instruction,null);
  assert.equal(review.confirm(p,"maker"),"hold");
  assert.equal(watch.sweep().length,1);

  assert.equal(await snapshot(image,clone,sha),sha);
  const second=use(openSqlitePayoutReview(clone,{...authority,epoch:"restored"}));
  denied(()=>second.reserve(p,"checker"));
  const next=propose(second);
  second.decide(next,"checker","approve");
  assert.equal(second.reserve(next,"checker").code,"reconcile");
  assert.equal(second.reserve(next,"checker").instruction,null);
  assert.equal(issueCount,1);
  assert.equal(claims,2);
  const copy=use(openSqliteRefundWatch(clone,{clock:()=>now}));
  assert.equal(copy.sweep().length,1);
  const good={...intent, status:"succeeded", verifiedAt:now, paymentRef:"mock-transfer"};
  for (const patch of [{amountMinor:"301"},{currency:"EUR"},{refundId:"other"},{destinationRef:"x"},
    {transactionId:"other"},{failureId:"other"},{status:"pending"},{verifiedAt:now-300000}]) {
    receipt={...good,...patch};
    assert.equal(second.confirm(next,"maker"),"hold");
    assert.equal(copy.sweep().length,1);
  }
  receipt=good;
  assert.equal(second.confirm(next,"maker"),"confirmed");
  assert.equal(second.confirm(next,"maker"),"confirmed");
  assert.equal(copy.observe(op,2,failure),"failed");
  assert.deepEqual(copy.sweep(),[]);
  assert.equal(copy.entries().length,2);
  assert.equal(second.history(op,"checker").filter(e=>e.event==="confirmed").length,1);
  assert.ok(second.history(op,"checker").some(e=>e.event==="rejected"));
  assert.equal(watch.sweep().length,1);
  console.log("PAYOUT_PASS independent approval, expiry, both sessions, rejection, 8 invalid receipts, 1 synthetic instruction, 0 transfers");
  console.log("RESTORE_PASS consistent snapshot, no overwrite, tampering held, stale approval rejected, external duplicate blocked");
} finally {
  for(const db of handles) db.close();
  registry.close();
  rmSync(dir,{recursive:true,force:true});
}
