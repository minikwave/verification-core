import "./witness-test.mjs";
import "./quorum-test.mjs";
// Node 22.13+; no network or provider credentials.
import {generateKeyPairSync} from "node:crypto";
import {authorize,authenticate,fingerprint,inspectApprovals} from "./approval-outbox.mjs";
import assert from "node:assert/strict";
import { mkdtempSync,copyFileSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqliteRefundWatch } from "@minikwave/verification-core/sqlite";
import { request,metadata } from "./journal.mjs";
import { rebuildApprovedPartials } from "./partial-registry.mjs";
import { projectPartials } from "./partial-project.mjs";

const order={orderId:"store1",charge:"ch_abc",transactionId:"pi_abc",currency:"USD",paidMinor:"1000"};
const inputs=[200,300,150].map((amount,i)=>request(order,"part-"+i,amount));
const history=n=>({
  charge:{object:"charge",id:order.charge,livemode:false,paid:true,captured:true,status:"succeeded",
    metadata:{order:order.orderId},payment_intent:order.transactionId,currency:"usd",amount:1000,
    amount_captured:1000,amount_refunded:[0,200,500,650][n],refunded:false},
  refunds:inputs.slice(0,n).map((input,i)=>({object:"refund",id:"re_test"+i,charge:order.charge,
    payment_intent:order.transactionId,currency:"usd",status:"succeeded",amount:Number(input.amountMinor),
    metadata:metadata(order,input)})).reverse()
});
{
  const {publicKey,privateKey}=generateKeyPairSync("ed25519");
  const anchor=fingerprint(publicKey);
  const data={run:"approval-test",order,inputs,count:inputs.length,version:1,actor:"reviewer",merchant:"store1",
    scope:"stripe-test",approvedAt:100,expires:200};
  const sign=record=>authorize(record,privateKey);
  const env=sign(data);
  const read=envelope=>authenticate(envelope,data.run,anchor);
  const plan=read(env);
  const states=inputs.map((input,ordinal)=>({op:input.operationId,ordinal,phase:ordinal<2?"fenced":"ready"}));
  const inspect=(snapshot=states,n=2,now=150)=>inspectApprovals(plan,snapshot,history(n),now);
  assert.deepEqual(inspect().ready,[2]);
  assert.throws(()=>read({...env,payload:env.payload+" "}));
  assert.throws(()=>read(authorize(data,generateKeyPairSync("ed25519").privateKey)));
  assert.throws(()=>authenticate(env,"other-run",anchor));
  assert.throws(()=>read(sign({...data,inputs:[inputs[0],inputs[1],inputs[1]]})));
  assert.throws(()=>read(sign({...data,order:{...order,paidMinor:"649"}})));
  assert.throws(()=>inspect(states.slice(1)));
  assert.throws(()=>inspect(states,2,99));
  assert.throws(()=>inspect(states,2,200));
  assert.throws(()=>inspect(states,1));
  assert.throws(()=>inspect(states,3));
  assert.throws(()=>inspect(states.map(x=>({...x,phase:"unknown"}))));
  assert.deepEqual(inspect(states.map(x=>({...x,phase:"fenced"})),3,201).ready,[]);
  console.log("OUTBOX_GUARD_PASS 11 holds, one authorized unsent, read-only after expiry");
}
const root=mkdtempSync(join(tmpdir(),"partials-"));
const file=join(root,"current"),backup=join(root,"earlier");
const postings=new Map();
const registry={async record(rows){
  const before=postings.size;
  for(const row of rows)if(postings.has(row.operation))assert.deepEqual(row,postings.get(row.operation));
  for(const row of rows)postings.set(row.operation,row);
  return postings.size-before;
}};
let watch=openSqliteRefundWatch(file);
const project=(n,h=history(n),r=registry)=>projectPartials({watch,order,
  merchant:"store1",inputs:inputs.slice(0,n),history:h,registry:r});
try {
  assert.equal((await project(1)).added,1);
  watch.close();copyFileSync(file,backup);
  watch=openSqliteRefundWatch(file);
  assert.equal((await project(2)).net,"500");
  assert.equal(watch.reserve(order,inputs[2]),"reserved");
  watch.close();
  watch=openSqliteRefundWatch(backup);
  // A reserve without a matching Stripe result is an investigation case.
  // Even the recovery adapter must not try to connect to the registry here.
  const approved={merchant:"store1",run:"run-one",count:3,order,inputs};
  let queries=0;
  const offline={query(){queries++;throw Error("should not touch registry");}};
  const repair=(manifest,h)=>rebuildApprovedPartials({watch,db:offline,run:"run-one",approved:manifest,history:h});
  await assert.rejects(repair(null,history(3)),/Unauthenticated scope/);
  await assert.rejects(repair({...approved,run:"other"},history(3)),/Unauthenticated scope/);
  await assert.rejects(repair({...approved,count:4},history(3)),/Unauthenticated scope/);
  await assert.rejects(repair(approved,history(2)),/Reconciliation held/);
  const pending=history(3); pending.refunds[0].status="pending";
  await assert.rejects(repair(approved,pending),/Reconciliation held/);
  assert.equal(queries,0);assert.equal(watch.entries().length,1);
  console.log("DUAL_GUARD_PASS 3 invalid manifests, missing and pending held, 0 registry writes");
  for(const mutate of [
    h=>h.refunds.pop(), h=>h.refunds.push(h.refunds[0]),h=>h.refunds[0].id=h.refunds[1].id,
    h=>h.refunds[0].status="pending",h=>h.refunds[0].failure_reason="expired_or_canceled_card",
    h=>h.refunds[1].id="re_changed",h=>h.refunds[0].amount=149,
    h=>h.refunds[0].metadata.operation="different",h=>h.charge.amount_refunded=1001,
    h=>h.charge.livemode=true,h=>h.refunds[0].currency="eur",h=>h.refunds[0].payment_intent="pi_other"
  ]){
    const bad=history(3);mutate(bad);
    await assert.rejects(project(3,bad));
    assert.equal(watch.entries().length,1);assert.equal(postings.size,2);
  }
  for(const key of ["currency","orderId","transactionId","amountMinor","action","adjustmentId","evidenceId"]){
    const copy=structuredClone(inputs);
    copy[2].receipt[key]=key==="evidenceId"?copy[0].receipt[key]:"other";
    const changed=history(3);changed.refunds[0].metadata=metadata(order,copy[2]);
    await assert.rejects(projectPartials({watch,order,merchant:"store1",inputs:copy,history:changed,registry}));
    assert.equal(postings.size,2);assert.equal(watch.entries().length,1);
  }
  await assert.rejects(project(3,history(3),{async record(){throw Error("offline");}}));
  assert.equal(watch.entries().length,1);
  // A crash between stores must not hide an unfinished local update.
  await assert.rejects(project(3,history(3),{async record(rows){
    await registry.record(rows);throw Error("lost response");
  }}));
  assert.equal(postings.size,3);assert.equal(watch.entries().length,1);
  const onDisk=watch;
  const interruption=Error("interrupted between writes");
  watch={...onDisk,reserve(o,i){
    if(i===inputs[2])throw interruption;
    return onDisk.reserve(o,i);
  }};
  await assert.rejects(project(3),e=>e===interruption);
  watch=onDisk;assert.equal(watch.entries().length,2);
  watch.close();watch=openSqliteRefundWatch(backup);
  assert.deepEqual(await project(3),{added:0,reused:3,rebuilt:1,entries:3,net:"650"});
  watch.close();watch=openSqliteRefundWatch(backup);
  assert.equal((await project(3)).rebuilt,0);
  assert.deepEqual(watch.sweep(),[]);
  console.log("PARTIAL_PASS 12 provider + 7 receipt conflicts, outage, lost commit, rebuilt 1+1, replay 0, total 650");
} finally {watch.close();rmSync(root,{recursive:true,force:true});}
