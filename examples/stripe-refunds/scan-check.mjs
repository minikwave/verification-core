// Count full validations rather than setting a machine-dependent timing threshold.
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { openSqliteRefundWatch } from "@minikwave/verification-core/sqlite";
import { refundGuard } from "../../src/refund-integrity.js";
const dir=mkdtempSync(join(tmpdir(),"watch-scale-")), file=join(dir,"watch.sqlite");
openSqliteRefundWatch(file).close();
const db=new DatabaseSync(file), peer=new DatabaseSync(file);
try {
  const addOrder=db.prepare("INSERT INTO rw_orders VALUES(?,?,?)");
  const addJob=db.prepare("INSERT INTO rw_jobs(op,adjustment,evidence,order_id,payload,deadline,status,refund) VALUES(?,?,?,?,?,10,'succeeded',?)");
  const addPosting=db.prepare("INSERT INTO rw_entries VALUES(?,'refund','100',1)");
  db.exec("BEGIN IMMEDIATE");
  for(let i=0;i<5000;i++) {
    const ctx={orderId:"o"+i,transactionId:"t"+i,currency:"USD",paidMinor:"100"};
    const j={operationId:"p"+i,action:"refund",adjustmentId:"a"+i,amountMinor:"100"};
    addOrder.run(ctx.orderId,ctx.transactionId,JSON.stringify(ctx));
    addJob.run(j.operationId,j.adjustmentId,"e"+i,ctx.orderId,JSON.stringify({...j,receipt:{...ctx,...j,evidenceId:"e"+i}}),"r"+i);
    addPosting.run(j.operationId);
  }
  db.exec("COMMIT");
  const guard=refundGuard(db);
  let scans=0;
  function run(fn=()=>{}) {
    db.exec("BEGIN IMMEDIATE");
    try {
      scans+=Number(guard.verify());
      fn();
      scans+=Number(guard.verify());
      db.exec("COMMIT");
    } catch(e) {guard.invalidate(); db.exec("ROLLBACK");throw e;}
  }
  for (let i=0;i<100;i++) run();
  assert.equal(scans,1);
  const mismatch="UPDATE rw_entries SET minor='101' WHERE op='p4999'";
  assert.throws(()=>run(()=>db.exec(mismatch)),{code:"ERR_REFUND_QUARANTINED"});
  run();
  assert.equal(scans,2);
  peer.exec(mismatch);
  assert.throws(()=>run(),{code:"ERR_REFUND_QUARANTINED"});
  console.log("SCAN_PASS 5000 orders, 100 unchanged transactions, 1 full scan, local + peer drift blocked");
} finally { peer.close();db.close();rmSync(dir,{recursive:true,force:true}); }
