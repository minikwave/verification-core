// Only the explicit --temporary mode and an isolated Railway QA mount can send.
import assert from "node:assert/strict";
import { randomUUID,createHash } from "node:crypto";
import { existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,chownSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";
import { openSqliteRefundWatch } from "@minikwave/verification-core/sqlite";
import { fixture } from "./fixture.mjs";
import { request } from "./journal.mjs";
import { stripe } from "./provider.mjs";
import { temporary } from "./temporary.mjs";
import { observation } from "./lifecycle.mjs";
import { snapshot } from "./snapshot.mjs";
import { provisionRegistry,restoreCompared } from "./compare-restore.mjs";

const live=process.argv[2]==="--temporary";
const sha=file=>createHash("sha256").update(readFileSync(file)).digest("hex");
const log=(name,info)=>console.log(name,JSON.stringify(info));
async function drill(root,provider,reader=provider) {
  const work=join(root,"work.sqlite"),source=join(root,"frozen.sqlite");
  const registry=join(root,"registry.sqlite"),target=join(root,"published.sqlite");
  const merchant="dedicated-single-sandbox",run=randomUUID();
  const watch=openSqliteRefundWatch(work),charges=new Map(),orders=[],inputs=[];
  provisionRegistry(registry);
  try {
    for(const [label,method,n] of [["late","pm_card_refundFail",300],
      ["pending","pm_card_pendingRefund",400],["lost","pm_card_visa",1000]]) {
      const order=await provider.create(run+"-"+label,method);
      charges.set(order.transactionId,order.charge);
      const input=request(order,label,n);
      orders.push(order);inputs.push(input);
      assert.equal(watch.reserve(order,input),"reserved");
      if(label==="lost")continue;
      await provider.send(order,input,true);
      const job=watch.jobs().at(-1);
      const proof=observation(job,order.charge,await provider.read(order,true));
      const status=watch.observe(input.operationId,job.version,proof);
      assert.equal(status,label==="late"?"succeeded":"pending");
    }
    assert.deepEqual(watch.jobs().map(j=>j.status),["succeeded","pending","unknown"]);
  } finally {watch.close();}
  const expected=await snapshot(work,source);
  await provider.send(orders[2],inputs[2],true); // Intentionally discard the response.
  const sent=provider.calls.refunds;
  assert.equal(sent,3);
  log("RESTORE_SEEDED",{live,sent,backup:["succeeded","pending","unknown"],net:300});
  const read=order=>reader.read(order,true);
  let ready=false;
  const before=openSqliteRefundWatch(work);
  const jobs=before.jobs();before.close();
  for(let n=0;n<(live?55:1);n++){
    const statuses=[];
    for(const [i,o] of orders.entries()) {
      const proof=observation(jobs[i],o.charge,await read(o));
      statuses.push(proof?.status??"held");
    }
    if(statuses.join()==="failed,succeeded,succeeded"){ready=true;break;}
    if(n%6===0)log("RESTORE_WAIT",{statuses});
    await pause(10000);
  }
  assert.ok(ready);
  const common={source,expected,registry,charges,merchant,read};
  if(!live){
    for (const [i,tweak] of [
      h=>h.refunds.pop(),h=>h.refunds.push(h.refunds[0]),
      h=>h.refunds[0].currency="eur",h=>h.charge.livemode=true,
      h=>h.refunds[0].failure_balance_transaction=null,h=>h.refunds[0].metadata.operation="other",
      h=>h.charge.amount_refunded=1,h=>h.refunds[0].amount=299,
      h=>h.refunds[0].payment_intent="pi_other",h=>h.refunds[0].status="pending"
    ].entries()){
      const bad=target+".bad"+i;
      await assert.rejects(restoreCompared({...common,target:bad,read:async o=>{
        const h=await read(o);tweak(h);return h;
      }}),{code:"REVIEW"});
      assert.ok(!existsSync(bad));
    }
  }
  const result=await restoreCompared({...common,target});
  assert.deepEqual(result,{state:"published",count:3,net:1400});
  const first=sha(target);
  const duplicate=target+".other";
  assert.deepEqual(await restoreCompared({...common,target:duplicate}),{state:"blocked",count:3});
  assert.ok(!existsSync(duplicate));
  assert.equal(sha(source),expected);assert.equal(sha(target),first);
  const db=new DatabaseSync(registry,{readOnly:true});
  assert.equal(db.prepare("SELECT count(*) n FROM claim WHERE candidate=? AND source=?").get(first,expected).n,3);
  db.close();
  const reopened=openSqliteRefundWatch(target);
  assert.deepEqual(reopened.jobs().map(j=>j.status),["failed","succeeded","succeeded"]);
  assert.equal(reopened.entries().filter(x=>x.kind==="reversal").length,1);
  assert.equal(reopened.entries().length,4);
  assert.deepEqual(reopened.sweep().map(c=>c.reason),["failed"]);reopened.close();
  assert.equal(provider.calls.refunds,sent);
  const previous=openSqliteRefundWatch(duplicate+".staging");
  assert.equal(previous.entries().length,1);previous.close();
  log(live?"STRIPE_COMPARE_PASS":"FIXTURE_COMPARE_PASS",{payments:3,refunds:sent,
    statuses:["failed","succeeded","succeeded"],netMinor:result.net,currency:"USD",
    openFailed:1,reversal:1,published:1,blocked:1,secondEntriesAdded:0,
    recoverySends:0,sourceUnchanged:true,calls:reader.calls});
}
async function main(){
  process.umask(0o077);
  if(!live){
    assert.equal(process.argv[2],"--fixture");
    const dir=mkdtempSync(join(tmpdir(),"compare-"));
    const source=fixture(dir,false), reader=fixture(dir,true);
    try{await drill(dir,source,reader);}finally{
      reader.close();source.close();rmSync(dir,{recursive:true,force:true});
    }
    return;
  }
  const scope=process.argv[4];
  assert.ok(/^[a-z0-9-]{8,40}$/.test(scope??"") && process.env.RAILWAY_VOLUME_MOUNT_PATH==="/data"
    && process.env.RAILWAY_SERVICE_NAME==="verification-core-checks" && process.env.RAILWAY_DEPLOYMENT_ID
    && readFileSync("/proc/self/mountinfo","utf8").includes(" /data "));
  const root="/data/vc-compare-"+scope;
  mkdirSync(root,{mode:0o700}); // Exclusive even if a previous process lost the response.
  chownSync(root,65534,65534);process.setgroups([]);process.setgid(65534);process.setuid(65534);
  delete process.env.VC_QA_WRAP;
  const key=process.argv[3]==="--test-key"?process.env.STRIPE_SANDBOX_KEY:temporary(process.argv[3]);
  delete process.env.STRIPE_SANDBOX_KEY;
  await drill(root,stripe(key));
}
main().catch(e=>{
  if(!live)console.error(e);
  else console.error("STRIPE_COMPARE_HELD",/^Stripe [a-z]+ HTTP \d{3}$/.test(e.message)?e.message:
    (["ERR_ASSERTION","REVIEW","EEXIST","ERR_SQLITE_ERROR"].includes(e.code)?e.code:"unavailable"));
  process.exitCode=1;
});
