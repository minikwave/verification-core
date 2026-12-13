// Disposable build container only. No network, Stripe or application credentials.
import pg from "pg";
import {generateKeyPairSync} from "node:crypto";
import {execFileSync} from "node:child_process";
import {copyFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import assert from "node:assert/strict";
import {openSqliteRefundWatch} from "@minikwave/verification-core/sqlite";
import {request,metadata} from "./journal.mjs";
import {authorize,authenticate,fingerprint,preserve,provisionApprovals,loadApproval,fence,inspectApprovals,recoverUnsent} from "./approval-outbox.mjs";
import {provision,postgresRegistry,rebuildApprovedPartials} from "./partial-registry.mjs";

assert.equal(process.argv[2],"--disposable-cluster");
const clients=[];
async function connect(database){
  const db=new pg.Client({host:"/var/run/postgresql",database,user:"postgres"});
  await db.connect();clients.push(db);return db;
}
const dir=mkdtempSync(join(tmpdir(),"vc-offline-")),file=join(dir,"ledger"),backup=join(dir,"first");
const run="one-test",order={orderId:"demo",transactionId:"pi_test",charge:"ch_test",currency:"USD",paidMinor:"1000"};
const inputs=[200,300,150,150].map((amount,i)=>request(order,"part-"+i,amount));
const plan={actor:"author",merchant:"fixture",scope:"stripe-test",version:1,approvedAt:Date.now()-3000,
  expires:Date.now()+600000,run,order,count:4,inputs};
const {publicKey,privateKey}=generateKeyPairSync("ed25519"),anchor=fingerprint(publicKey);
const envelope=authorize(plan,privateKey);
const refunds=[],sends=[];
const provider={
  async send(o,input){
    sends.push(input.operationId);
    refunds.push({object:"refund",id:"re_"+sends.length,status:"succeeded",amount:+input.amountMinor,
      charge:o.charge,payment_intent:o.transactionId,metadata:metadata(o,input),currency:"usd"});
  },
  async read(){
    return {refunds:structuredClone(refunds).reverse(),
      charge:{id:order.charge,object:"charge",livemode:false,paid:true,captured:true,status:"succeeded",
      payment_intent:order.transactionId,metadata:{order:order.orderId},currency:"usd",amount:1000,
      amount_captured:1000,amount_refunded:refunds.reduce((s,r)=>s+r.amount,0),refunded:false}};
  }
};
let watch;
try {
  const independent=await connect("vc_authority"),first=await connect("vc_original");
  await provisionApprovals(independent);await preserve(independent,run,anchor,envelope);
  await assert.rejects(preserve(independent,run,anchor,envelope),e=>e.code==="23505");
  await assert.rejects(independent.query("UPDATE vc_approval_qa.authorizations SET signature='other' WHERE run=$1",[run]),/immutable/);
  await assert.rejects(independent.query("DELETE FROM vc_approval_qa.outbox WHERE run=$1",[run]),/immutable/);
  assert.throws(()=>authenticate({...envelope,payload:envelope.payload+" "},run,anchor));
  assert.throws(()=>authenticate(envelope,"other",anchor));
  assert.throws(()=>authenticate(envelope,run,"other"));
  const workers=await Promise.all(Array.from({length:12},()=>connect("vc_authority")));
  const winners=await Promise.all(workers.map(client=>fence(client,plan,0)));
  assert.equal(winners.filter(Boolean).length,1);
  await provider.send(order,inputs[0]);
  await provision(first);
  await first.query("INSERT INTO vc_partial_qa.runs(run,phase) VALUES($1,'offline')",[run]);
  watch=openSqliteRefundWatch(file);
  const project=(db,n,history)=>rebuildApprovedPartials({db,run,watch,history,
    approved:{...plan,count:n,inputs:inputs.slice(0,n)}});
  assert.equal((await project(first,1,await provider.read())).net,"200");
  watch.close();copyFileSync(file,backup);watch=openSqliteRefundWatch(file);
  assert.ok(await fence(independent,plan,1));await provider.send(order,inputs[1]);
  assert.equal((await project(first,2,await provider.read())).net,"500");
  const env={PGHOST:"/var/run/postgresql",PATH:"/usr/bin:/bin",PGUSER:"postgres"};
  const dump=execFileSync("pg_dump",["-Fc","-n","vc_partial_qa","vc_original"],{env});
  assert.ok(await fence(independent,plan,2));
  // The caller cannot know whether Stripe accepted #3. A missing record
  // is not enough to authorize #3 again or to send #4 early.
  const pending=await loadApproval(independent,run,anchor);
  assert.deepEqual(pending.states.map(x=>x.phase),["fenced","fenced","fenced","ready"]);
  const missing=await provider.read();
  assert.throws(()=>inspectApprovals(plan,pending.states,missing),/Approval held/);
  await provider.send(order,inputs[2]);
  watch.close();watch=openSqliteRefundWatch(backup);
  execFileSync("pg_restore",["-e","-d","vc_restored"],{input:dump,env});
  const db=await connect("vc_restored"),registry=postgresRegistry(db,run);
  assert.equal((await registry.count()).posted,2);assert.equal(watch.entries().length,1);
  const history=await provider.read();
  assert.throws(()=>inspectApprovals(plan,pending.states.slice(1),history));
  assert.throws(()=>inspectApprovals(plan,pending.states,history,plan.expires));
  const conflict=structuredClone(history);conflict.refunds[0].metadata.operation=inputs[3].operationId;
  assert.throws(()=>inspectApprovals(plan,pending.states,conflict));
  const worker={client:independent,run,anchor,provider,verifyCandidates:async({confirmed,history})=>{
    assert.equal(confirmed.length,history.refunds.length);await project(db,confirmed.length,history);
  }};
  await assert.rejects(recoverUnsent({...worker,provider:{...provider,read:async()=>missing}}),/Approval held/);
  assert.equal(sends.length,3);
  // A second disconnection occurs after the only previously unsent request.
  await assert.rejects(recoverUnsent({...worker,provider:{...provider,async send(o,i){
    await provider.send(o,i);throw Error("lost after accepted");
  }}}),/lost after accepted/);
  assert.equal(sends.length,4);
  assert.equal((await recoverUnsent(worker)).sent,0);
  assert.equal((await recoverUnsent(worker)).sent,0);
  assert.deepEqual(sends,inputs.map(x=>x.operationId));
  assert.deepEqual(await registry.count(),{posted:4,net:"800",unique_refunds:4,payments:1});
  assert.equal(watch.entries().length,4);assert.equal(watch.sweep().length,0);
  await assert.rejects(independent.query("UPDATE vc_approval_qa.outbox SET phase='ready',attempted=NULL WHERE run=$1",[run]),/immutable/);
  console.log("AUTHORITY_PASS 12 connections, 1 winner, 4 approvals, 3 sent, 1 unsent, second lost reply, 4 unique, 800, no replay");
}finally{
  await Promise.all(clients.map(client=>client.end()));
  watch?.close();rmSync(dir,{recursive:true,force:true});
}
