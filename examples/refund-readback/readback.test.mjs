import { test } from "node:test";
import assert from "node:assert/strict";
import { replayRefunds } from "./readback.mjs";

const common = {provider:"provider-A",orderId:"sample",transactionId:"payment",currency:"USD"};
const order = {...common,paidMinor:"50"};
const plan = [{reference:"first",amountMinor:"20"},{reference:"second",amountMinor:"30"}];
function snapshot() {
  return {...order,complete:true,refundedMinor:"50",
    rows:plan.map((entry,i)=>({...common,...entry,evidenceId:"refund-"+i,status:"succeeded"})).reverse()};
}
for (const policy of ["receipt-only","receipt-or-payment"]) {
  test(policy+" confirms in approval order and replays without dispatch",()=>{
    const history=snapshot();
    const before=structuredClone(history);
    const result={status:"MATCH",dispatch:false,decisions:[
      {code:"partial",remainingMinor:"30",replay:"retry"},
      {code:"refunded",remainingMinor:"0",replay:"retry"},
    ]};
    assert.deepEqual(replayRefunds(order,plan,history,policy),result);
    assert.deepEqual(replayRefunds(order,plan,history,policy),result);
    assert.deepEqual(history,before);
  });
  for (const [name,edit] of Object.entries({
    "mixed providers":h=>{h.rows[0].provider="provider-B"},
    "different payment":h=>{h.rows[0].transactionId="elsewhere"},
    "different order":h=>{h.orderId="other"},
    "wrong currency":h=>{h.rows[0].currency="EUR"},
    "missing page":h=>{h.complete=false},
    "unresolved":h=>{h.rows[0].status="pending"},
    "late failure":h=>{h.rows[0].status="failed"},
    "reused evidence":h=>{h.rows[0].evidenceId=h.rows[1].evidenceId},
    "swapped amounts":h=>{h.rows[0].amountMinor="20";h.rows[1].amountMinor="30"},
    "double slot":h=>{h.rows.push({...h.rows[0],evidenceId:"new"})},
    "balance mismatch":h=>{h.refundedMinor="20"},
    "unobserved refund":h=>{h.rows.shift();h.refundedMinor="20"},
  })) test(policy+" holds "+name,()=>{
    const history=snapshot();
    edit(history);
    const result=replayRefunds(order,plan,history,policy);
    assert.equal(result.status,"REVIEW");
    assert.equal(result.dispatch,false);
    assert.equal(result.decisions,undefined);
  });
}
test("check the approval set before using an observation",()=>{
  assert.equal(replayRefunds(order,[plan[0],plan[0]],snapshot()).reason,"approval");
  assert.equal(replayRefunds(order,[...plan,{reference:"third",amountMinor:"1"}],snapshot()).reason,"over-approved");
});
