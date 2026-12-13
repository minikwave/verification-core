// Disposable PostgreSQL 15 + mounted SQLite. No production account, no public listener.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync,readFileSync,writeFileSync,mkdirSync,chownSync} from "node:fs";
import {createHash,randomUUID,randomBytes,createCipheriv,createDecipheriv} from "node:crypto";
import pg from "pg";
import {openSqliteRefundWatch,verifyRefundSnapshot} from "@minikwave/verification-core/sqlite";
import {temporary} from "./temporary.mjs";
import {stripe} from "./provider.mjs";
import {request} from "./journal.mjs";
import {projectPartials} from "./partial-project.mjs";
import {provision,postgresRegistry,rebuildApprovedPartials} from "./partial-registry.mjs";

const [mode,contact,run]=process.argv.slice(2);
const log=(event,info)=>console.log("DUAL_"+event,JSON.stringify(info));
const hash=data=>createHash("sha256").update(data).digest("hex");
function seal(wrap,kind,data){
  const iv=randomBytes(12),c=createCipheriv("aes-256-gcm",wrap,iv);
  c.setAAD(Buffer.from(run+"/"+kind));
  const encrypted=Buffer.concat([c.update(data),c.final()]);
  return Buffer.concat([iv,c.getAuthTag(),encrypted]);
}
function open(wrap,kind,data){
  const c=createDecipheriv("aes-256-gcm",wrap,data.subarray(0,12));
  c.setAAD(Buffer.from(run+"/"+kind));c.setAuthTag(data.subarray(12,28));
  return Buffer.concat([c.update(data.subarray(28)),c.final()]);
}
const localEnv={PATH:"/usr/bin:/bin",PGHOST:"/var/run/postgresql",PGDATABASE:"postgres",PGUSER:"postgres"};
function dump(){
  return execFileSync("pg_dump",["--format=custom","--no-owner","--no-acl","--schema=vc_partial_qa","postgres"],
    {env:localEnv,stdio:["ignore","pipe","pipe"],timeout:20000});
}
function restore(data){
  execFileSync("pg_restore",["--exit-on-error","--single-transaction","--no-owner","--no-acl","-d","postgres"],
    {input:data,env:localEnv,stdio:["pipe","pipe","pipe"],timeout:20000});
}
async function main(){
  const {RAILWAY_SERVICE_NAME:name,RAILWAY_VOLUME_MOUNT_PATH:mount,RAILWAY_DEPLOYMENT_ID:dep,RAILWAY_VOLUME_NAME:vol}=process.env;
  assert.ok(name==="verification-core-checks" && mount==="/data" && vol && dep &&
    /^dr-[a-f0-9]{14}$/.test(run) && readFileSync("/proc/self/mountinfo","utf8").includes(" /data "));
  const seed=mode==="--temporary";
  assert.ok(seed||mode==="--advance"||mode==="--audit");
  const root=mount+"/vc-"+run,file=root+"/ledger.sqlite",late=root+"/later";
  const uid=Number(execFileSync("id",["-u","postgres"])),gid=Number(execFileSync("id",["-g","postgres"]));
  assert.ok(uid>0&&gid>0);
  if(seed&&!existsSync(root)){mkdirSync(root,{mode:0o700});chownSync(root,uid,gid);}
  process.setgroups([]);process.setgid(gid);process.setuid(uid);process.umask(0o077);
  const url=process.env.VC_DR_ARCHIVE,wrap=Buffer.from(process.env.VC_DR_WRAP??"","hex");
  assert.ok(url&&new URL(url).hostname.endsWith(".railway.internal")&&wrap.length===32);
  delete process.env.VC_DR_ARCHIVE;delete process.env.VC_DR_WRAP;
  const vault=new pg.Client({connectionString:url,connectionTimeoutMillis:12000,statement_timeout:20000});
  const db=new pg.Client({user:"postgres",database:"postgres",host:"/var/run/postgresql",statement_timeout:10000});
  await vault.connect();
  let watch;
  try {
    await db.connect();
    const query=(sql,args=[])=>vault.query(sql,args);
    assert.equal((await db.query("SELECT to_regnamespace('vc_partial_qa') AS s")).rows[0].s,null);
    assert.equal((await query("SELECT pg_try_advisory_lock(hashtextextended($1,1)) AS ok",[run])).rows[0].ok,true);
    if(seed){
      await query(`CREATE SCHEMA IF NOT EXISTS vc_dual_qa;
        CREATE TABLE IF NOT EXISTS vc_dual_qa.archive (
          run text PRIMARY KEY, phase text NOT NULL, created timestamptz DEFAULT now(),
          plan bytea, archive bytea, finished bytea, finalhash text, last_deploy text
        )`);
      await provision(db);
      await db.query("INSERT INTO vc_partial_qa.runs(run,phase) VALUES($1,'fixture')",[run]);
      assert.ok(!existsSync(file));
      // Verify the exact dump/restore utilities on a local disposable scratch database first.
      execFileSync("createdb",["preflight"],{env:localEnv,stdio:"pipe"});
      execFileSync("pg_restore",["-e","-d","preflight"],{input:dump(),env:localEnv,stdio:"pipe"});
      await query("INSERT INTO vc_dual_qa.archive(run,phase) VALUES($1,'initializing')",[run]);
    }
    const record=(await query("SELECT *,created>now()-interval '1 hour' AS fresh FROM vc_dual_qa.archive WHERE run=$1",[run])).rows[0];
    assert.ok(record && record.last_deploy!==hash(dep));
    const update=async (sql,args=[])=>assert.equal((await query(sql,[run,...args])).rowCount,1);
    const registry=postgresRegistry(db,run);
    const stats=async()=>{
      const r=await registry.count();
      assert.equal(watch.entries().length,r.posted);
      assert.equal(watch.entries().reduce((a,e)=>a+Number(e.minor),0),Number(r.net));
      return r;
    };
    if(record.phase==="done"){
      assert.ok(!record.plan&&!record.archive&&record.finalhash===hash(record.finished));
      restore(record.finished);
      assert.ok(verifyRefundSnapshot(file));watch=openSqliteRefundWatch(file);
      const after=await stats();
      assert.deepEqual(after,{posted:3,net:"650",unique_refunds:3,payments:1});
      assert.equal(watch.sweep().length,0);
      log("AUDIT",{...after,blankCluster:true,dispatch:(await db.query("SELECT COUNT(*) FROM vc_partial_qa.dispatch")).rows[0].count,keysCleared:true,sends:0});
      return;
    }
    assert.ok(record.fresh);
    let api,manifest;
    if(seed){
      assert.equal(record.phase,"initializing");
      const key=temporary(contact);
      api=stripe(key);
      const order=await api.create("vc-partials-"+randomUUID());
      const approved={run,merchant:"sandbox-only",order,count:3,
        inputs:[200,300,150].map((n,i)=>request(order,"approved-"+i,n))};
      manifest={approved,key,originalVolume:hash(vol)};
      await update("UPDATE vc_dual_qa.archive SET plan=$2 WHERE run=$1",
        [seal(wrap,"plan",Buffer.from(JSON.stringify(manifest)))]);
      log("CONNECTED",{test:true,amount:1000,approved:approved.count});
    }else{
      manifest=JSON.parse(open(wrap,"plan",record.plan));
      assert.equal(manifest.approved.run,run);
      api=stripe(manifest.key);
    }
    const {approved}=manifest;
    const {merchant,inputs,order}=approved;
    const op=i=>hash(JSON.stringify([merchant,inputs[i].operationId]));
    const dispatch=async i=>{
      assert.equal(watch.reserve(order,inputs[i]),"reserved");
      assert.equal(await registry.reserve(op(i),i),true);
      await api.send(order,inputs[i]);
    };
    const project=async n=>projectPartials({watch,merchant,order,inputs:inputs.slice(0,n),
      registry,history:await api.read(order,true)});
    if(seed){
      watch=openSqliteRefundWatch(file);
      await dispatch(0);
      assert.equal((await project(1)).net,"200");
      watch.close();watch=null;
      const backup=seal(wrap,"first",dump());
      await update("UPDATE vc_dual_qa.archive SET phase='first',archive=$2,finalhash=$3,last_deploy=$4 WHERE run=$1",
        [backup,hash(readFileSync(file)),hash(dep)]);
      log("BACKUP_READY",{sqliteEntries:1,net:200,refunds:api.calls.refunds,pgBackup:true});return;
    }
    assert.ok(verifyRefundSnapshot(file));
    assert.equal(hash(readFileSync(file)),record.finalhash);assert.ok(!existsSync(late));
    if(record.phase==="first"&&mode==="--advance"){
      assert.equal(manifest.originalVolume,hash(vol));
      restore(open(wrap,"first",record.archive));
      watch=openSqliteRefundWatch(file);
      assert.equal((await stats()).net,"200");
      await api.resumeFixture(order);
      assert.equal((await project(1)).added,0);
      await update("UPDATE vc_dual_qa.archive SET phase='sending' WHERE run=$1");
      writeFileSync(late,"after",{flag:"wx",flush:true});
      await dispatch(1);assert.equal((await project(2)).net,"500");
      const before=dump();
      await update("UPDATE vc_dual_qa.archive SET archive=$2 WHERE run=$1",[seal(wrap,"second",before)]);
      await dispatch(2);assert.equal((await project(3)).net,"650");
      const prior=await stats();
      assert.deepEqual(prior,{posted:3,net:"650",unique_refunds:3,payments:1});
      watch.close();watch=null;
      await update("UPDATE vc_dual_qa.archive SET phase='restore',last_deploy=$2 WHERE run=$1",[hash(dep)]);
      log("RESTORE_READY",{...prior,secondBackup:hash(before).slice(0,12),backupCount:2,
        additionalRefunds:api.calls.refunds,sqliteEntries:3,dispatch:3});return;
    }
    assert.equal(record.phase,"restore");assert.notEqual(manifest.originalVolume,hash(vol));
    const older=open(wrap,"second",record.archive);
    restore(older);
    const before=await registry.count();
    assert.deepEqual(before,{posted:2,net:"500",unique_refunds:2,payments:1});
    assert.equal(await registry.reserved(op(2),2),false);
    watch=openSqliteRefundWatch(file);assert.equal(watch.entries().length,1);
    const history=await api.read(order,true);
    const rebuild=(h)=>rebuildApprovedPartials({db,run,approved,watch,history:h});
    for(const mutate of [
      h=>h.refunds.pop(),h=>h.refunds.push(h.refunds[0]),h=>h.refunds[0].status="pending",
      h=>h.refunds[0].amount++,h=>h.refunds[0].metadata.evidence="other",h=>h.charge.amount_refunded++,
      h=>h.refunds[1].id="re_unexpected"
    ]){
      const bad=structuredClone(history);mutate(bad);
      await assert.rejects(rebuild(bad));
      assert.equal(await registry.reserved(op(2),2),false);
      assert.deepEqual(await registry.count(),before);assert.equal(watch.entries().length,1);
    }
    const restored=await rebuild(history);
    assert.deepEqual(restored,{added:1,reused:2,rebuilt:2,entries:3,net:"650"});
    for(let i=0;i<3;i++){
      assert.equal(await registry.reserved(op(i),i),true);
      assert.equal(await registry.reserve(op(i),i),false);
    }
    watch.close();watch=openSqliteRefundWatch(file);
    const replay=await rebuild(await api.read(order,true));
    assert.deepEqual(replay,{added:0,reused:3,rebuilt:0,entries:3,net:"650"});
    const final=await stats();
    assert.deepEqual(final,{posted:3,net:"650",unique_refunds:3,payments:1});
    assert.equal(api.calls.refunds,0);assert.equal(watch.sweep().length,0);
    const published=dump();
    await update("UPDATE vc_dual_qa.archive SET phase='done',plan=NULL,archive=NULL,finished=$2,finalhash=$3,last_deploy=$4 WHERE run=$1",
      [published,hash(published),hash(dep)]);
    log("RESTORED",{...final,blankCluster:true,secondBackup:hash(older).slice(0,12),newVolume:true,
      sqliteVerified:true,pgBefore:2,sqliteBefore:1,addedDispatch:1,addedPosting:restored.added,
      addedLocal:restored.rebuilt,holds:7,blocked:3,retry:replay.added,recoverySends:api.calls.refunds,
      lists:api.calls.lists,details:api.calls.details,pending:0,credentialsCleared:true});
  } finally {watch?.close();await db.end();await vault.end();}
}
main().catch(e=>{
  const reason=/^(Stripe [a-z]+ HTTP \d{3}|Conflicting external record|Reconciliation held)$/.test(e.message)?
    e.message:/^[A-Z0-9_]{3,32}$/.test(e.code||"")?e.code:"held";
  log("HELD",{reason,line:e.stack?.match(/dual-loss\.mjs:(\d+):/)?.[1]});process.exitCode=1;
});
