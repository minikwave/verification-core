// Disposable build container only. No network, Stripe or application credentials.
import pg from "pg";
import {fixture} from "./approval-fixture.mjs";
import {execFileSync} from "node:child_process";
import {copyFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import assert from "node:assert/strict";
import {openSqliteRefundWatch} from "@minikwave/verification-core/sqlite";
import {request,metadata} from "./journal.mjs";
import {authority,createPrimary,provisionLog} from "./approval-archive.mjs";
import {recoverApproved} from "./recover-approved.mjs";
import {provision,postgresRegistry,rebuildApprovedPartials} from "./partial-registry.mjs";

assert.equal(process.argv[2],"--disposable-cluster");
const clients=[];
async function connect(database){
  const db=new pg.Client({host:"/var/run/postgresql",database,user:"postgres"});
  await db.connect();clients.push(db);return db;
}
const dir=mkdtempSync(join(tmpdir(),"vc-offline-")),file=join(dir,"ledger"),backup=join(dir,"first");
const run="one-test",order={orderId:"demo",transactionId:"pi_test",charge:"ch_test",currency:"USD",paidMinor:"1000"};
const inputs=[200,300,150,150,50,50,50].map((amount,i)=>request(order,"part-"+i,amount));
const plan={actor:"author",merchant:"fixture",scope:"stripe-test",version:1,approvedAt:Date.now()-3000,
  expires:Date.now()+600000,run,order,count:7,inputs};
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
const f=fixture(plan);
try{
  const primary=await connect("vc_authority"),vault=await connect("vc_original");
  await provisionLog(vault);
  await createPrimary(primary,f.envelope);
  const opts={client:primary,backup:vault,run,anchor:f.anchor};
  const auth=await authority(opts);
  await auth.append(await auth.read(auth.base),f.initial);
  const start=await auth.read();
  const competitors=await Promise.all(Array.from({length:12},async()=>authority({...opts,
    client:await connect("vc_authority"),backup:await connect("vc_original")})));
  const race=await Promise.allSettled(competitors.map(other=>other.fence(start,0)));
  assert.equal(race.filter(x=>x.status==="fulfilled").length,1);
  await provider.send(order,inputs[0]);
  const base=await auth.read();
  const pg={env:{PATH:"/usr/bin:/bin"},stdio:"pipe"};
  const dump=execFileSync("pg_dump",["-Fc","vc_authority"],pg);
  const h=await auth.append(base,f.changes(base.head));
  await assert.rejects(auth.fence(base,4),/Checkpoint changed/);
  await assert.rejects(auth.fence(base,6),/Checkpoint changed/);
  for(const i of [1,2]){
    await auth.fence(await auth.read(),i);
    await provider.send(order,inputs[i]);
  }
  execFileSync("pg_restore",["-e","-d","vc_restored"],{...pg,input:dump});
  const restored=await authority({...opts,client:await connect("vc_restored")});
  await assert.rejects(restored.read(h),/Checkpoint changed/);
  const checkpoint=(await auth.read()).head;
  const copy=await restored.read(checkpoint);
  assert.deepEqual(copy.states,["fenced","fenced","fenced","ready","withdrawn","insufficient","insufficient"]);
  const projected=[];
  const project=async({confirmed})=>{projected.push(confirmed.length);};
  await assert.rejects(recoverApproved({authority:restored,checkpoint,project,provider:{...provider,
    async send(o,i){await provider.send(o,i);throw Error("lost reply");}}}),/lost reply/);
  const result=await recoverApproved({authority:restored,checkpoint:(await restored.read()).head,provider,project});
  assert.equal(result.sent,0);assert.deepEqual(projected,[3,4]);
  assert.deepEqual(sends,inputs.slice(0,4).map(i=>i.operationId));
  assert.equal(result.history.charge.amount_refunded,800);
  console.log("QUORUM_PG_PASS 12 contenders, 1 winner, restored signed backup, stale decisions denied, replay zero, net 800");
}finally{
  await Promise.all(clients.map(c=>c.end()));rmSync(dir,{recursive:true,force:true});
}
