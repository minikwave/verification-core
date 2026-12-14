import test from "node:test";
import assert from "node:assert/strict";
import {checkOrders} from "./check.mjs";
const now=1900000000000;
function pair(){
  const orders=["a","b"].map(n=>({orderId:"order-"+n,intentId:"intent-"+n,jobId:"job-"+n,
    executionId:"execution-"+n,receiptId:"receipt-"+n,chainId:"42472",txHash:"0x"+n.repeat(64),
    amountMinor:"1250",currency:"USD",deliverableSha256:"f".repeat(64)}));
  const reads=orders.map(o=>({...o,environment:"test",references:"PASS",observedAtMs:now}));
  return [{schema:"orders/v1",environment:"test",orders},{schema:"reads/v1",reads}];
}
function expect(edit,status){
  const [a,b]=pair(); edit(a.orders,b.reads);
  const result=checkOrders(a,b,now);
  assert.equal(result.status,status);
  assert.equal(result.canCharge||result.canRetry||result.canComplete,false);
  assert.doesNotMatch(JSON.stringify(result),/order-a|1250|receipt-b|0xaaa/);
  return result;
}
test("joins independently ordered rows and allows a repeat read",()=>{
  const [a,b]=pair(); b.reads.reverse();
  const r=checkOrders(a,b,now);
  assert.equal(r.status,"PASS");assert.deepEqual(checkOrders(a,b,now),r);
});
test("missing row, stale or pending read and missing file remain unresolved",()=>{
  for(const edit of [(_,b)=>b.pop(),(_,b)=>delete b[0].deliverableSha256,
      (_,b)=>b[0].observedAtMs-=300001,(_,b)=>b[0].observedAtMs++,
      (_,b)=>b[0].references="REVIEW",(_,b)=>delete b[0].amountMinor]){
    expect(edit,"REVIEW");
  }
});
test("independent conflicts block even with a green upstream",()=>{
  for(const key of ["intentId","jobId","executionId","receiptId","txHash","chainId",
     "amountMinor","currency","deliverableSha256","environment","references"]){
    expect((_,b)=>b[0][key]=key==="references"?"BLOCK":"foreign","BLOCK");
  }
});
test("duplicate usage, canonical hash casing, extra rows and conflicting rows block",()=>{
  expect((_,b)=>b.push(b[0]),"BLOCK");
  expect((a,b)=>a[1].txHash=b[1].txHash="0x"+"A".repeat(64),"BLOCK");
  expect((a,b)=>a[1].receiptId=b[1].receiptId=a[0].receiptId,"BLOCK");
  expect((_,b)=>b[0].orderId="unregistered","BLOCK");
  expect((_,b)=>{b[0].references="REVIEW";b[0].currency="EUR"},"BLOCK");
});
test("reject empty, invalid and substituted registers",()=>{
  const [a,b]=pair();
  assert.throws(()=>checkOrders(b,b,now));
  assert.throws(()=>checkOrders({...a,orders:[]},b,now));
  a.orders[0].amountMinor=1250;
  assert.throws(()=>checkOrders(a,b,now));
});
