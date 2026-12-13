// Opt-in Railway only, using synthetic Stripe test payments and one controlled scope.
import { DatabaseSync } from "node:sqlite";
import { openSqliteRefundWatch,verifyRefundSnapshot } from "@minikwave/verification-core/sqlite";
import { createHash, randomUUID, randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { existsSync, mkdirSync, chownSync, readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import pg from "pg";
import { temporary } from "./temporary.mjs";
import { request } from "./journal.mjs";
import { stripe } from "./provider.mjs";
import { provision,postgresRegistry } from "./partial-registry.mjs";
import { projectPartials } from "./partial-project.mjs";

const mode=process.argv[2], run=process.argv[4];
const hash=v=>createHash("sha256").update(v).digest("hex");
const log=(event,summary)=>console.log("MULTI_"+event,JSON.stringify(summary));
const merchant="single-stripe-test-merchant";
const amounts=[200,300,150];
function seal(obj,wrap){
  const nonce=randomBytes(12),c=createCipheriv("aes-256-gcm",wrap,nonce);
  c.setAAD(Buffer.from(run));
  const data=Buffer.concat([c.update(JSON.stringify(obj)),c.final()]);
  return Buffer.concat([nonce,c.getAuthTag(),data]);
}
function open(data,wrap){
  const c=createDecipheriv("aes-256-gcm",wrap,data.subarray(0,12));
  c.setAAD(Buffer.from(run));c.setAuthTag(data.subarray(12,28));
  return JSON.parse(Buffer.concat([c.update(data.subarray(28)),c.final()]).toString());
}
async function main(){
  const {RAILWAY_SERVICE_NAME:name,RAILWAY_VOLUME_MOUNT_PATH:mount,RAILWAY_DEPLOYMENT_ID:dep,RAILWAY_VOLUME_NAME:vol}=process.env;
  assert.ok(name==="verification-core-checks" && mount==="/data" && vol && dep &&
    /^[a-z0-9-]{8,48}$/.test(run) && readFileSync("/proc/self/mountinfo","utf8").includes(" /data "));
  const seed=mode==="--temporary";
  assert.ok(seed || mode==="--advance" || mode==="--recover");
  const root=mount+"/vc-partials-"+run,file=root+"/ledger.sqlite",sentinel=root+"/post-backup";
  process.umask(0o077);
  if(seed && !existsSync(root)){mkdirSync(root,{mode:0o700});chownSync(root,65534,65534);}
  process.setgroups([]);process.setgid(65534);process.setuid(65534);
  const wrap=Buffer.from(process.env.VC_PARTIAL_WRAP??"","hex");
  assert.equal(wrap.length,32);
  const url=process.env.VC_REGISTRY_URL;
  assert.ok(url && new URL(url).hostname.endsWith(".railway.internal"));
  delete process.env.VC_REGISTRY_URL;delete process.env.VC_PARTIAL_WRAP;
  const db=new pg.Client({connectionString:url,connectionTimeoutMillis:12000,statement_timeout:15000});
  await db.connect();
  let watch;
  try{
    const query=(sql,args=[])=>db.query(sql,args);
    assert.ok((await query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked",["vc_partial_qa/"+run])).rows[0].locked);
    if(seed){
      await provision(db);
      assert.ok(!existsSync(file));
      await query("INSERT INTO vc_partial_qa.runs(run,phase) VALUES($1,'initializing')",[run]);
    }
    const record=(await query("SELECT *,created>now()-interval '1 hour' AS fresh FROM vc_partial_qa.runs WHERE run=$1",[run])).rows[0];
    assert.ok(record);
    const registry=postgresRegistry(db,run);
    if(record.phase==="done"){
      assert.ok(!record.vault && existsSync(file) && verifyRefundSnapshot(file));
      watch=openSqliteRefundWatch(file);
      const counts=await registry.count();
      assert.equal(watch.entries().length,3);assert.equal(counts.posted,3);
      assert.equal(watch.entries().reduce((sum,x)=>sum+Number(x.minor),0),650);
      log("AUDIT",{...counts,credentialsCleared:true,sends:0});return;
    }
    assert.ok(record.fresh);
    let order,api,inputs;
    if(seed){
      const key=process.argv[3]==="--test-key"?process.env.STRIPE_SANDBOX_KEY:temporary(process.argv[3]);
      api=stripe(key);
      order=await api.create("vc-partials-"+randomUUID());
      await query("UPDATE vc_partial_qa.runs SET vault=$2 WHERE run=$1",[run,seal({order,key},wrap)]);
      log("CONNECTED",{test:true,store:"postgres",paymentMinor:1000});
    }else{
      assert.ok(existsSync(file) && verifyRefundSnapshot(file));
      const decoded=open(record.vault,wrap);order=decoded.order;api=stripe(decoded.key);
    }
    inputs=amounts.map((n,i)=>request(order,"part-"+i,n));
    const operation=i=>hash(JSON.stringify([merchant,inputs[i].operationId]));
    const before=existsSync(file)?hash(readFileSync(file)):null;
    const project=async n=>projectPartials({watch,order,inputs:inputs.slice(0,n),
      history:await api.read(order,true),registry,merchant});
    const dispatch=async i=>{
      assert.equal(watch.reserve(order,inputs[i]),"reserved");
      assert.equal(await registry.reserve(operation(i),i),true);
      await api.send(order,inputs[i]); // never use this response for ledger reconciliation
    };
    if(seed){
      watch=openSqliteRefundWatch(file);
      await dispatch(0);
      const first=await project(1);
      assert.deepEqual(first,{added:1,reused:0,rebuilt:1,entries:1,net:"200"});
      watch.close();watch=null;
      await query("UPDATE vc_partial_qa.runs SET phase='backup',initial_hash=$2,initial_volume=$3,initial_deploy=$4 WHERE run=$1",
        [run,hash(readFileSync(file)),hash(vol),hash(dep)]);
      log("BACKUP_READY",{...first,requests:api.calls.refunds,volume:hash(vol).slice(0,10)});return;
    }
    assert.notEqual(hash(dep),record.initial_deploy);
    if(record.phase==="backup" && mode==="--advance"){
      assert.equal(before,record.initial_hash);assert.equal(record.initial_volume,hash(vol));
      assert.ok(!existsSync(sentinel));
      await api.resumeFixture(order);
      watch=openSqliteRefundWatch(file);
      assert.equal((await project(1)).added,0);
      await query("UPDATE vc_partial_qa.runs SET phase='dispatching' WHERE run=$1",[run]);
      writeFileSync(sentinel,"after",{flag:"wx",flush:true});
      await dispatch(1);
      assert.equal((await project(2)).added,1);
      await dispatch(2); // no posting after this response
      assert.equal(watch.entries().length,2);
      const state=await registry.count();assert.equal(state.net,"500");
      await query("UPDATE vc_partial_qa.runs SET phase='restore' WHERE run=$1",[run]);
      log("RESTORE_READY",{...state,additionalRequests:api.calls.refunds,thirdPosted:false});return;
    }
    // No provider write is reachable on rollback. Never initialize a missing registry.
    assert.equal(record.phase,"restore");assert.ok(!existsSync(sentinel));
    assert.equal(before,record.initial_hash);assert.notEqual(hash(vol),record.initial_volume);
    const prior=await registry.count();
    assert.equal(prior.posted,2);assert.equal(prior.net,"500");
    watch=openSqliteRefundWatch(file);
    assert.equal(watch.entries().length,1);
    for(let i=0;i<inputs.length;i++)assert.equal(await registry.reserved(operation(i),i),true);
    const restored=await project(3);
    assert.deepEqual(restored,{added:1,reused:2,rebuilt:2,entries:3,net:"650"});
    watch.close();watch=openSqliteRefundWatch(file);
    const retry=await project(3);
    assert.deepEqual(retry,{added:0,reused:3,rebuilt:0,entries:3,net:"650"});
    const final=await registry.count();
    assert.deepEqual(final,{posted:3,net:"650",unique_refunds:3,payments:1});
    assert.equal(api.calls.refunds,0);assert.equal(api.calls.lists,4);assert.equal(api.calls.details,6);
    assert.equal(watch.sweep().length,0);
    await query("UPDATE vc_partial_qa.runs SET phase='done',vault=NULL WHERE run=$1",[run]);
    log("RESTORED",{...final,volumeChanged:true,exactBackup:true,priorExternal:2,priorLocal:1,
      newExternal:restored.added,rebuilt:restored.rebuilt,blockedDispatch:3,retryAdded:retry.added,
      recoverySends:api.calls.refunds,lists:api.calls.lists,details:api.calls.details,credentialsCleared:true});
  } finally {watch?.close();await db.end();}
}
main().catch(e=>{
 const safe=/^(?:Stripe [a-z]+ HTTP \d{3}|Conflicting external record|Reconciliation held)$/.test(e.message)?
   e.message:(/^[A-Z_0-9]{3,32}$/.test(e.code||"")?e.code:"unavailable");
 log("HELD",{reason:safe,line:e.stack?.match(/multi-volume\.mjs:(\d+):/)?.[1]});process.exitCode=1;
});
