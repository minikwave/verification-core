// Synthetic host and independent reservation database. No payment credentials.
import { openSqliteRefundWatch, planRefundRecovery, releaseRefundCopy, verifyRefundSnapshot } from "@minikwave/verification-core/sqlite";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import assert from "node:assert/strict";

const dir=mkdtempSync(join(tmpdir(),"recovery-"));
const file=join(dir,"frozen.sqlite"), target=join(dir,"candidate.sqlite");
const sha=p=>createHash("sha256").update(readFileSync(p)).digest("hex");
const now=500000, paid={orderId:"o",transactionId:"t",currency:"USD",paidMinor:"1001"};
const refunds=[], outside=join(dir,"separate.sqlite");
function post(w,op,amountMinor) {
  const body={action:"refund",adjustmentId:"a"+op,amountMinor};
  const req={...body,operationId:op,receipt:{...paid,...body,evidenceId:"e"+op}};
  const proof={...req.receipt,operationId:op,refundId:"r"+op,status:"succeeded"};
  assert.equal(w.reserve(paid,req),"reserved");
  assert.equal(w.observe(op,0,proof),"succeeded");
  return proof;
}
try {
  let w=openSqliteRefundWatch(file,{clock:()=>100});
  refunds.push(post(w,"L","401"),post(w,"R","600"));
  w.close();
  const setup=new DatabaseSync(file);
  setup.prepare("UPDATE rw_orders SET context=?").run(JSON.stringify({...paid,paidMinor:"1000"}));
  setup.close();
  const original=sha(file), held={code:"ERR_RECOVERY_HELD"};
  const list={...paid,paidMinor:"1000",merchant:"merchant",netMinor:"401",reference:"batch",complete:true,
    observedAt:now-1,refunds:[{...refunds[1],status:"failed",failureId:"f",reason:"declined",failedAt:4000},refunds[0]]};
  let crash=true;
  const host={merchant:"merchant",epoch:"new",clock:()=>now,readVerifiedStatement:()=>list,
    liveApproval:(role,digest)=>({role,digest,actor:role,session:"s-"+role,approved:true,active:true,at:now-1}),
    claimOnce({key,binding}) {
      const db=new DatabaseSync(outside);
      try {
        db.exec("CREATE TABLE IF NOT EXISTS claims(k TEXT PRIMARY KEY,b TEXT NOT NULL) STRICT");
        const inserted=db.prepare("INSERT OR IGNORE INTO claims VALUES(?,?)").run(key,binding).changes;
        if(crash) { crash=false; throw Error("interrupted-after-claim"); }
        return inserted?"first":db.prepare("SELECT b FROM claims WHERE k=?").get(key).b===binding?"resume":"blocked";
      } finally { db.close(); }
    }};
  const plan=planRefundRecovery(file,host);
  assert.deepEqual([plan.op,plan.priorMinor,plan.netMinor],["R","1001","401"]);
  for(const partial of [
    {complete:false},{currency:"EUR"},{observedAt:now-300000},{observedAt:now+1},
    {paidMinor:"1001"},{transactionId:"other"},{merchant:"other"},{netMinor:"400"},
    {refunds:list.refunds.slice(1)},{refunds:[refunds[0],refunds[0]]},
    ...[{amountMinor:"599"},{transactionId:"other"},{status:"pending"},{reason:""},{failureId:""},{evidenceId:"other"}]
      .map(x=>({refunds:[{...list.refunds[0],...x},refunds[0]]}))
  ]) assert.throws(()=>planRefundRecovery(file,{...host,readVerifiedStatement:()=>({...list,...partial})}),held);
  for(const invalid of [{active:false},{at:now-300000},{actor:"reviewer"},{session:"s-reviewer"},{digest:"other"},{approved:false}])
    assert.throws(()=>releaseRefundCopy(file,target,plan.digest,{...host,
      liveApproval:(role,d)=>({...host.liveApproval(role,d),...(role==="approver"?invalid:{})})}),held);
  let reads=0;
  assert.throws(()=>releaseRefundCopy(file,target,plan.digest,{...host,readVerifiedStatement:()=>
    ++reads===1?list:{...list,reference:"new"}}),held);
  assert.ok(!existsSync(outside) && !existsSync(target));
  assert.throws(()=>releaseRefundCopy(file,target,plan.digest,host),/interrupted-after-claim/);
  assert.ok(!existsSync(target));
  const result=releaseRefundCopy(file,target,plan.digest,host);
  assert.equal(sha(target),result.copy);
  assert.equal(verifyRefundSnapshot(target),true);
  const other={...host,epoch:"later",readVerifiedStatement:()=>({...list,observedAt:now})};
  assert.throws(()=>releaseRefundCopy(file,target,plan.digest,host),held);
  assert.throws(()=>releaseRefundCopy(file,target+"2",plan.digest,other),held);
  assert.throws(()=>releaseRefundCopy(file,target+"2",planRefundRecovery(file,other).digest,other),held);
  assert.ok(!existsSync(target+"2"));
  assert.equal(sha(target),result.copy);
  const registry=new DatabaseSync(outside,{readOnly:true});
  assert.equal(registry.prepare("SELECT count(*) n FROM claims").get().n,1);
  registry.close();
  assert.equal(sha(file),original);
  assert.throws(()=>verifyRefundSnapshot(file),{code:"ERR_REFUND_QUARANTINED"});
  w=openSqliteRefundWatch(target);
  assert.deepEqual(w.entries().map(x=>x.minor),["401","600","-600"]);
  assert.equal(w.sweep()[0].reason,"failed");
  assert.equal(w.observe("R",2,refunds[1]),"hold");
  assert.equal(w.entries().length,3);
  w.close();
  console.log("RECOVERY_COPY_PASS original quarantined, candidate 401, 16 statement holds, 6 grant holds, 1 resumed claim, 0 transfers");

  const live=join(dir,"live");
  let clock=1;
  const watch=()=>openSqliteRefundWatch(live,{clock:()=>clock,reviewAfterMs:1});
  w=watch();
  const peer=watch();
  const proof=post(w,"late","100");
  assert.equal(w.observe("late",1,null),"hold");
  assert.equal(peer.claim("late","first"),true);
  assert.equal(w.observe("late",2,proof),"succeeded");
  assert.equal(peer.sweep().length,0);
  clock=4;
  const failed={...proof,status:"failed",failureId:"txn",reason:"declined"};
  assert.equal(peer.observe("late",3,failed),"failed");
  assert.equal(w.sweep()[0].owner,null);
  assert.equal(w.claim("late","second"),true);
  assert.equal(peer.observe("late",4,failed),"failed");
  assert.equal(w.sweep()[0].owner,"second");
  assert.equal(peer.claim("late","third"),false);
  assert.equal(w.history().filter(e=>e.event==="reopened").length,1);
  w.close();peer.close();
  console.log("REOPEN_PASS two connections, ownership reset once, active claim preserved");
} finally {rmSync(dir,{recursive:true,force:true});}
