// Synthetic restores only. All SQL fixture edits target a new temporary directory.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqliteRefundWatch, openSqlitePayoutReview, verifyRefundSnapshot } from "@minikwave/verification-core/sqlite";
import { snapshot } from "./snapshot.mjs";

const dir = mkdtempSync(join(tmpdir(),"refund-admission-"));
const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const held = {code:"ERR_REFUND_QUARANTINED"};
const open = file => openSqliteRefundWatch(file,{clock:()=>100});
let calls = 0;
const external = () => { calls++; throw Error("Unexpected external call"); };
const authority = { epoch:"new", resolveOperator:external, isSessionActive:external,
  verifyFailure:external, claimOnce:external, lookupPayment:external };
const order = {orderId:"a", transactionId:"t", currency:"USD", paidMinor:"1000"};
function request(operationId,amountMinor) {
  const body = {action:"refund", adjustmentId:"adj-"+operationId, amountMinor:String(amountMinor)};
  return {...body,operationId,receipt:{...order,...body,evidenceId:"proof-"+operationId}};
}
const receipt = req => ({...req.receipt,operationId:req.operationId,status:"succeeded",refundId:"r-"+req.operationId});
const first = request("first",401), second = request("second",600);
const failure = {...receipt(second),status:"failed",failureId:"f",reason:"declined"};
function post(w,ctx,req) {
  assert.equal(w.reserve(ctx,req),"reserved");
  assert.equal(w.observe(req.operationId,0,receipt(req)),"succeeded");
}
function change(file,sql,...params) {
  const db = new DatabaseSync(file);
  try { assert.equal(db.prepare(sql).run(...params).changes,1); } finally { db.close(); }
}

try {
  const valid = join(dir,"valid");
  let w = open(valid);
  post(w,order,first);
  assert.equal(w.reserve(order,second),"blocked");
  assert.equal(w.entries().length,1);
  w.close();

  for (const reversed of [false,true]) {
    const file = join(dir,reversed?"reverse-order":"original-order");
    w = open(file);
    const ctx = {...order,paidMinor:"1001"};
    for (const req of reversed?[second,first]:[first,second]) post(w,ctx,req);
    const pay = openSqlitePayoutReview(file,authority);
    // Model an already inconsistent image. Its digest and SQLite structure are valid.
    change(file,"UPDATE rw_orders SET context=? WHERE id='a'",JSON.stringify(order));
    const digest = hash(file);
    assert.throws(()=>verifyRefundSnapshot(file),held);
    assert.throws(()=>open(file),held);
    assert.throws(()=>openSqlitePayoutReview(file,authority),held);
    const target = file+".live";
    await assert.rejects(snapshot(file,target,digest),held);
    assert.equal(existsSync(target),false);
    await assert.rejects(snapshot(file,target),held);
    // A handle opened before the inconsistent commit must not bypass quarantine.
    for (let i=0;i<5;i++) assert.throws(()=>w.observe("second",1,receipt(second)),held);
    assert.throws(()=>w.observe("second",1,failure),held);
    assert.throws(()=>w.observe("second",1,null),held);
    assert.throws(()=>w.reserve(order,second),held);
    assert.throws(()=>w.sweep(),held);
    assert.throws(()=>pay.reserve("p","approver"),held);
    assert.equal(calls,0);
    assert.deepEqual(w.entries().map(r=>r.minor).sort(),["401","600"]);
    pay.close(); w.close();
    assert.equal(hash(file),digest);
    assert.equal(existsSync(target),false);
  }

  for (const posted of [true,false]) {
    const src = join(dir,posted?"keep":"record"), dst = src+"-restored";
    w = open(src);
    post(w,order,request("first",400));
    assert.equal(w.reserve(order,second),"reserved");
    if (posted) assert.equal(w.observe("second",0,receipt(second)),"succeeded");
    w.close();
    const digest = await snapshot(src,src+".bak");
    await snapshot(src+".bak",dst,digest);
    for (let i=0;i<5;i++) {
      w = open(dst);
      if (!i) assert.equal(w.entries().length,posted?2:1);
      assert.equal(w.observe("second",Number(posted)+i,receipt(second)),"succeeded");
      assert.deepEqual(w.entries().map(e=>e.minor),["400","600"]);
      w.close();
    }
    w = open(dst);
    assert.equal(w.observe("second",Number(posted)+5,failure),"failed");
    assert.equal(w.observe("second",Number(posted)+6,receipt(second)),"hold");
    assert.deepEqual(w.entries().map(e=>e.minor),["400","600","-600"]);
    w.close();
    assert.equal(verifyRefundSnapshot(dst),true);
    change(dst,"UPDATE rw_entries SET minor='-599' WHERE kind='reversal'");
    assert.throws(()=>verifyRefundSnapshot(dst),held);
  }

  const big = join(dir,"big");
  w=open(big);
  const ctx={...order,paidMinor:"9007199254740993"};
  post(w,ctx,request("huge","9007199254740992"));
  post(w,ctx,request("one","1"));
  w.close();
  change(big,"UPDATE rw_orders SET context=?",JSON.stringify({...ctx,paidMinor:"9007199254740992"}));
  assert.throws(()=>verifyRefundSnapshot(big),held);
  change(valid,"UPDATE rw_entries SET kind='unrecognized'");
  assert.throws(()=>verifyRefundSnapshot(valid),held);
  console.log("QUARANTINE_PASS 1001/1000 both orders, unchanged SHA256, 0 external calls, 5x KEEP + RECORD, reversal, BigInt");
} finally { rmSync(dir,{recursive:true,force:true}); }
