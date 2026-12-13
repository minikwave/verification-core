import {witness,compareArchive,release} from "./witness-client.mjs";
// Disposable PostgreSQL 15 + mounted SQLite. No production account, no public listener.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync,readFileSync,writeFileSync,mkdirSync,chownSync} from "node:fs";
import {createHash,randomUUID,randomBytes,createCipheriv,createDecipheriv} from "node:crypto";
import pg from "pg";
import {openSqliteRefundWatch,verifyRefundSnapshot} from "@minikwave/verification-core/sqlite";
import {temporary} from "./temporary.mjs";
import {fixture} from "./approval-fixture.mjs";
import {authority,createPrimary,provisionLog} from "./approval-archive.mjs";
import {replay} from "./approval-policy.mjs";
import {recoverApproved} from "./recover-approved.mjs";
import {stripe} from "./provider.mjs";
import {request} from "./journal.mjs";
import {projectPartials} from "./partial-project.mjs";
import {provision,postgresRegistry,rebuildApprovedPartials} from "./partial-registry.mjs";

const [mode,contact,run]=process.argv.slice(2);

const log=(event,info)=>console.log("REMOTE_"+event,JSON.stringify(info));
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
  const authSecret=process.env.VC_WITNESS_AUTH;
  delete process.env.VC_WITNESS_AUTH;
  const url=process.env.VC_WITNESS_ARCHIVE,wrap=Buffer.from(process.env.VC_WITNESS_WRAP??"","hex");
  assert.ok(url&&new URL(url).hostname.endsWith(".railway.internal")&&wrap.length===32);
  delete process.env.VC_WITNESS_ARCHIVE;delete process.env.VC_WITNESS_WRAP;
  const vault=new pg.Client({connectionString:url,connectionTimeoutMillis:12000,statement_timeout:20000});
  const db=new pg.Client({user:"postgres",database:"postgres",host:"/var/run/postgresql",statement_timeout:10000});
  await vault.connect();
  const primary=new pg.Client({user:"postgres",database:"vc_authority",host:"/var/run/postgresql"});
  const dumpAuth=()=>execFileSync("pg_dump",["--format=custom","--no-owner","--no-acl","vc_authority"],
    {env:localEnv,stdio:["ignore","pipe","pipe"],timeout:20000});
  let watch;
  try {
    await db.connect();
    execFileSync("createdb",["vc_authority"],{env:localEnv,stdio:"pipe"});
    await primary.connect();
    const blank=async(client,table)=>(await client.query("SELECT to_regclass($1) AS existing",[table])).rows[0].existing===null;
    assert.ok(await blank(primary,"authority")&&await blank(db,"vc_partial_qa.postings"));
    const query=(sql,params=[])=>db.query(sql,params);
    const external=async(sql,params=[])=>vault.query(sql,params);
    assert.ok((await external("SELECT pg_try_advisory_lock(hashtextextended($1,1)) AS ok",[run])).rows[0].ok);
    const signed=witness({host:"papers-review-checks.railway.internal",secret:authSecret,run});
    const bytes=()=>execFileSync("pg_dump",["--format=custom","--no-owner","--no-acl","--schema=vc_quorum","postgres"],
      {env:localEnv,stdio:["ignore","pipe","pipe"],timeout:20000});
    const readCopy=async slot=>(await external("SELECT revision,blob FROM vc_witness.copies WHERE run=$1 AND slot=$2",[run,slot])).rows[0];
    async function writeCopy(slot,point){
      await external(`INSERT INTO vc_witness.copies(run,slot,revision,blob) VALUES($1,$2,$3,$4)
        ON CONFLICT(run,slot) DO UPDATE SET revision=EXCLUDED.revision,blob=EXCLUDED.blob`,
        [run,slot,point.revision,point.blob]);
    }
    const pack=(kind,data)=>seal(wrap,"witness-"+kind,data).toString("base64");
    const unpack=(kind,blob)=>open(wrap,"witness-"+kind,Buffer.from(blob,"base64"));
    let expected=0,firstKey,damage=false,rollback=false;
    async function gate(index,head){
      const blob=pack("attempt",Buffer.from(JSON.stringify({run,index,head})));
      const checked=await release(signed,expected,blob);
      expected=checked.revision;
      assert.equal(expected,[1,3,4,6][index]);
      assert.equal(checked.version,index===3?2:1);
    }
    async function publish(phase){
      const blob=pack("archive",bytes());
      const point=await release(signed,expected,blob,phase==="restore");
      expected=point.revision;
      assert.equal(point.revision,{base:2,restore:5,done:7}[phase]);
      assert.equal(point.version,phase==="base"?1:2);
      if(phase==="restore")assert.notEqual(firstKey,point.publicHash);
      await writeCopy("active",point);
      if(phase==="base")await writeCopy("base",point);
      assert.equal(compareArchive(await readCopy("active"),await signed()),"current");
      return point;
    }
    if(seed){
      await external(`CREATE SCHEMA IF NOT EXISTS vc_witness;
        CREATE TABLE IF NOT EXISTS vc_witness.copies(run text,slot text,revision integer NOT NULL,blob text NOT NULL,
        PRIMARY KEY(run,slot))`);
      assert.ok(!await readCopy("active"));
      const probe=witness({host:"papers-review-checks.railway.internal",secret:authSecret,
        run:"dr-"+randomBytes(7).toString("hex")});
      const prior=await release(probe,0,pack("probe",randomBytes(32)));
      assert.equal(prior.version,1);
      await assert.rejects(probe({expected:0,blob:prior.blob}),/Stale witness/);
      log("SIGNER",{remote:"OpenBao",keyVersion:prior.version,cas:true,privateKeyExported:false});
      await provisionLog(db);
      await query(`CREATE TABLE IF NOT EXISTS vc_quorum.backups(
        run text PRIMARY KEY,phase text NOT NULL,created timestamptz DEFAULT now(),plan bytea,
        registry bytea,approvals bytea,checkpoint text,anchor text,filehash text,last_deploy text)`);
      await query("INSERT INTO vc_quorum.backups(run,phase) VALUES($1,'init')",[run]);
      await provision(db);
      await db.query("INSERT INTO vc_partial_qa.runs(run,phase) VALUES($1,'fixture')",[run]);
      assert.ok(!existsSync(file));
      execFileSync("createdb",["preflight"],{env:localEnv,stdio:"pipe"});
      execFileSync("pg_restore",["-e","-d","preflight"],{input:dump(),env:localEnv,stdio:"pipe"});
    }else{
      const evidence=await signed();
      expected=evidence.revision;firstKey=evidence.publicHash;
      // Unfinished attempt-only checkpoints require operator reconciliation.
      assert.ok(mode==="--audit"?expected===7:[2,5].includes(expected));
      assert.equal(evidence.version,expected===2?1:2);
      let copy=await readCopy("active");
      if(expected===5){
        assert.equal(compareArchive(copy,evidence),"corrupt");
        assert.throws(()=>unpack("archive",copy.blob));damage=true;
        const base=await readCopy("base");
        // Rewind the entire primary backup, including its former digest, to
        // an authentic, decryptable point that predates the withdrawal.
        await writeCopy("active",base);
        copy=await readCopy("active");
        assert.ok(unpack("archive",copy.blob).length>0);
        assert.equal(compareArchive(copy,evidence),"rollback");
        await assert.rejects(signed({expected:copy.revision,blob:copy.blob}),/Stale witness/);
        rollback=true;
        const confirmed=await signed();
        assert.equal(compareArchive(evidence,confirmed),"current");
        assert.ok(unpack("archive",confirmed.blob).length>0);
        await writeCopy("active",confirmed);copy=await readCopy("active");
        log("TAMPER",{corrupt:damage,rollback,oldRevision:base.revision,latest:expected,staleWriteHeld:true,sends:0});
      }
      assert.equal(compareArchive(copy,await signed()),"current");
      assert.ok(await blank(db,"vc_quorum.backups"));
      restore(unpack("archive",copy.blob));
    }
    const record=(await query("SELECT *,created>now()-interval '1 hour' AS fresh FROM vc_quorum.backups WHERE run=$1",[run])).rows[0];
    assert.ok(record&&record.last_deploy!==hash(dep));
    const update=async(sql,...args)=>assert.equal((await query(sql,[run,...args])).rowCount,1);
    const registry=postgresRegistry(db,run);
    const stats=async()=>{
      const r=await registry.count();
      assert.equal(watch.entries().length,r.posted);
      assert.equal(watch.entries().reduce((a,e)=>a+Number(e.minor),0),Number(r.net));
      return r;
    };
    let api,meta,created;
    const audit=record.phase==="done";
    if(!audit)assert.ok(record.fresh);
    if(seed){
      assert.equal(record.phase,"init");
      const key=temporary(contact);
      api=stripe(key);
      const order=await api.create("vc-partials-"+randomUUID());
      const approvedAt=Date.now()-1000;
      created=fixture({run,order,version:1,scope:"stripe-test",actor:"fixture-owner",merchant:"sandbox-only",
        approvedAt,expires:approvedAt+3600000,count:7,
        inputs:[200,300,150,150,50,50,50].map((n,i)=>request(order,"approved-"+i,n))});
      await createPrimary(primary,created.envelope);
      meta={key,anchor:created.anchor,original:hash(vol)};
      log("CONNECTED",{test:true,amount:1000,requests:7,threshold:2});
    }else{
      assert.ok(verifyRefundSnapshot(file)&&!existsSync(late));
      if(!audit)assert.equal(hash(readFileSync(file)),record.filehash);
      if(audit){
        assert.ok(!record.plan&&mode==="--audit");
        meta={anchor:record.anchor};
      }else{
        meta=JSON.parse(open(wrap,"plan",record.plan));
        assert.equal(meta.anchor,record.anchor);
        api=stripe(meta.key);
      }
      // A separate empty database and schema on every deployment.
      const authDump=audit?record.approvals:open(wrap,"authority",record.approvals);
      execFileSync("pg_restore",["--exit-on-error","--single-transaction","--no-owner","--no-acl","-d","vc_authority"],
        {input:authDump,env:localEnv,stdio:["pipe","pipe","pipe"],timeout:20000});
      restore(audit?record.registry:open(wrap,record.phase,record.registry));
    }
    const auth=await authority({client:primary,backup:db,run,anchor:meta.anchor});
    if(seed)await auth.append(await auth.read(auth.base),created.initial);
    const baseChanges=(await primary.query("SELECT count(*)::int AS n FROM changes")).rows[0].n;
    let current=await auth.read(seed?undefined:record.checkpoint);
    const {inputs,order,merchant}=current.plan;
    const op=i=>hash(JSON.stringify([merchant,inputs[i].operationId]));
    const expectedStates=["fenced","fenced","fenced","fenced","withdrawn","insufficient","insufficient"];
    const final={posted:4,net:"800",unique_refunds:4,payments:1};
    watch=openSqliteRefundWatch(file);
    if(audit){
      assert.deepEqual(current.states,expectedStates);
      assert.deepEqual(await stats(),final);
      assert.equal(watch.sweep().length,0);
      assert.deepEqual(current.sequence,[0,1,2,3]);
      log("AUDIT",{...final,checkpoint:expected,blankRegistry:true,blankAuthority:true,retained:7,keysCleared:true,
        signatures:true,withdrawn:1,insufficient:2,sends:0});return;
    }
    const dispatch=async i=>{
      assert.equal(current.states[i],"ready");
      assert.equal(watch.reserve(order,inputs[i]),"reserved");
      assert.equal(await registry.reserve(op(i),i),true);
      const head=await auth.fence(current,i);
      current=await auth.read(head);
      await gate(i,head);
      await api.send(order,inputs[i]);
    };
    const project=async n=>projectPartials({watch,merchant,order,inputs:inputs.slice(0,n),
      registry,history:await api.read(order,true)});
    if(seed){
      await dispatch(0);
      assert.equal((await project(1)).net,"200");
      watch.close();watch=null;
      const approvals=seal(wrap,"authority",dumpAuth());
      // Create the signed successor only after freezing the base snapshot.
      // No issuer private key or approver private key leaves this process.
      meta.change=created.changes(current.head);
      const plan=seal(wrap,"plan",Buffer.from(JSON.stringify(meta)));
      await update(`UPDATE vc_quorum.backups SET phase='base',plan=$2,registry=$3,approvals=$4,
        checkpoint=$5,anchor=$6,filehash=$7,last_deploy=$8 WHERE run=$1`,
        plan,seal(wrap,"base",dump()),approvals,current.head,meta.anchor,hash(readFileSync(file)),hash(dep));
      await publish("base");
      log("BACKUP_READY",{sqliteEntries:1,pgBackup:true,authorityBackup:true,changes:2,net:200,refunds:api.calls.refunds});
      return;
    }
    await api.resumeFixture(order);
    if(record.phase==="base"&&mode==="--advance"){
      assert.equal(hash(vol),meta.original);
      assert.equal(baseChanges,2);
      assert.equal((await stats()).net,"200");
      assert.equal((await project(1)).added,0);
      const previous=current;
      assert.equal(previous.states[4],"ready");
      assert.equal(previous.states[6],"ready");
      await update("UPDATE vc_quorum.backups SET phase='changing' WHERE run=$1");
      writeFileSync(late,"advanced",{flag:"wx",flush:true});
      const head=await auth.append(current,meta.change);
      current=await auth.read(head);
      assert.deepEqual(current.states,["fenced","ready","ready","ready","withdrawn","insufficient","insufficient"]);
      await assert.rejects(auth.fence(previous,4),/Checkpoint changed/);
      await assert.rejects(auth.fence(previous,6),/Checkpoint changed/);
      await dispatch(1);assert.equal((await project(2)).net,"500");
      const older=dump();
      await dispatch(2); // discard the reply before local observation
      assert.equal((await stats()).posted,2);
      await update(`UPDATE vc_quorum.backups SET phase='restore',registry=$2,
        checkpoint=$3,last_deploy=$4 WHERE run=$1`,seal(wrap,"restore",older),current.head,hash(dep));
      const point=await publish("restore");
      const broken=Buffer.from(point.blob,"base64");
      broken[broken.length-1]^=1;
      await writeCopy("active",{...point,blob:broken.toString("base64")});
      assert.equal(compareArchive(await readCopy("active"),point),"corrupt");
      log("RESTORE_READY",{rotated:point.version,damaged:true,attempts:3,registry:2,sqliteEntries:2,changes:current.entries.length,
        rotation:1,withdrawn:1,staleGrantsBlocked:2,additionalRefunds:api.calls.refunds,lostResponse:1});return;
    }
    assert.equal(mode,"--advance");assert.equal(record.phase,"restore");
    assert.notEqual(hash(vol),meta.original);assert.equal(baseChanges,2);
    assert.equal(current.entries.length,5);
    assert.deepEqual(current.states,["fenced","fenced","fenced","ready","withdrawn","insufficient","insufficient"]);
    const stored=JSON.parse((await primary.query("SELECT envelope FROM authority")).rows[0].envelope);
    assert.throws(()=>replay(stored,run,meta.anchor,current.entries.slice(0,2),record.checkpoint));
    const before=await registry.count();
    assert.equal(before.posted,2);assert.equal(watch.entries().length,1);
    const initialHistory=await api.read(order,true);
    assert.equal(initialHistory.refunds.length,3);
    const guarded={...auth,async fence(view,index){
      const head=await auth.fence(view,index);
      await gate(index,head);
      return head;
    }};
    const settings={authority:guarded,provider:api,checkpoint:record.checkpoint,
      project:({confirmed,history,plan})=>rebuildApprovedPartials({db,run,watch,history,
        approved:{...plan,inputs:confirmed,count:confirmed.length}})};
    const hidden=structuredClone(initialHistory);
    hidden.refunds=hidden.refunds.filter(r=>r.metadata.operation!==inputs[2].operationId);
    hidden.charge.amount_refunded=500;
    await assert.rejects(recoverApproved({...settings,provider:{read:async()=>hidden}}),/Unconfirmed/);
    assert.equal(api.calls.refunds,0);
    const recovered=await recoverApproved(settings);
    assert.equal(recovered.sent,1);assert.deepEqual(recovered.view.states,expectedStates);
    const ids=recovered.history.refunds.map(r=>r.metadata.operation);
    assert.deepEqual(ids.sort(),inputs.slice(0,4).map(i=>i.operationId).sort());
    assert.equal(new Set(recovered.history.refunds.map(r=>r.id)).size,4);
    const replayed=await recoverApproved({...settings,checkpoint:recovered.view.head});
    assert.equal(replayed.sent,0);
    for(let i=0;i<inputs.length;i++)await assert.rejects(auth.fence(recovered.view,i),/Not authorized/);
    assert.equal(api.calls.refunds,1);
    assert.deepEqual(await stats(),final);assert.equal(watch.sweep().length,0);
    await update(`UPDATE vc_quorum.backups SET phase='done',plan=NULL,registry=$2,approvals=$3,
      checkpoint=$4,last_deploy=$5 WHERE run=$1`,dump(),dumpAuth(),recovered.view.head,hash(dep));
    const published=await publish("done");
    log("RESTORED",{...final,damage,rollback,version:published.version,checkpoint:published.revision,volumeChanged:true,blankRegistry:true,blankAuthority:true,
      sqliteBefore:1,pgBefore:2,baseChanges,replayedChanges:current.entries.length-baseChanges,
      stripeBefore:initialHistory.refunds.length,requests:7,eligible:4,withdrawn:1,
      staleKey:1,singleSigner:1,deniedOnStripe:0,staleCheckpointHeld:true,ambiguousHeld:true,
      sent:recovered.sent,retry:replayed.sent,duplicate:0,pending:0,lists:api.calls.lists,details:api.calls.details});
  } finally {watch?.close();await primary.end();await db.end();await vault.end();}
}
main().catch(e=>{
  const reason=/^(Stripe [a-z]+ HTTP \d{3}|Conflicting external record|Reconciliation held)$/.test(e.message)?
    e.message:/^[A-Z0-9_]{3,32}$/.test(e.code||"")?e.code:"held";
  log("HELD",{reason,line:e.stack?.match(/remote-loss\.mjs:(\d+):/)?.[1]});process.exitCode=1;
});
