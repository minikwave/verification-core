import {fixture} from "./approval-fixture.mjs";
import {replay,digest} from "./approval-policy.mjs";
import {request} from "./journal.mjs";
import assert from "node:assert/strict";

const order={orderId:"demo",transactionId:"pi_test",charge:"ch_test",currency:"USD",paidMinor:"1000"};
const run="offline-rotation";
const inputs=[200,300,150,150,50,50,50].map((n,i)=>request(order,"item"+i,n));
const {envelope,anchor,initial,changes,tests}=fixture({order,run,inputs,count:7,version:1,actor:"operator",
  merchant:"fixture",scope:"stripe-test",approvedAt:1,expires:10000});
const check=(rows,head=digest(rows.at(-1)))=>replay(envelope,run,anchor,rows,head);
const before=check([initial]);
const mark=(view,index)=>({kind:"fence",previous:view.head,index,op:inputs[index].operationId,at:500});
const first=mark(before,0),next=changes(digest(first)),events=[initial,first,next];
const after=check(events);
assert.deepEqual(after.states,["fenced","ready","ready","ready","withdrawn","insufficient","insufficient"]);
assert.equal(before.states[4],"ready");assert.equal(before.states[6],"ready");
const {sign,a,b,renewed,rotate,withdraw}=tests;
const change=(...ev)=>check([initial,first,sign(digest(first),ev)]);
assert.equal(change(rotate,renewed(3)).states[3],"insufficient");
assert.equal(change(rotate,renewed(3),b(3)).states[3],"ready");
assert.equal(check([...events,mark(after,3)]).states[3],"fenced");
const bad={...b(3),index:4};
const badClaim={...initial,events:[withdraw]};
for(const invalid of [
  ()=>check(events.slice(0,2),after.head),()=>check([initial,next]),()=>check([initial,initial]),
  ()=>change(a(1)),()=>change(rotate,a(5)),()=>change({...rotate,epoch:3}),
  ()=>change(rotate,{...rotate,actor:"bob"}),()=>change(rotate,renewed(3),renewed(3)),
  ()=>change(withdraw,withdraw),()=>change({...withdraw,index:0}),()=>change(bad),
  ()=>check([badClaim]),()=>check([...events,mark(after,4)]),()=>check([...events,mark(after,5)]),
  ()=>check([...events,mark(after,6)]),()=>check([...events,mark(after,0)]),
  ()=>check([...events,{...mark(after,3),at:10000}]),()=>check([...events,{...mark(after,3),op:inputs[4].operationId}]),
  ()=>replay(envelope,"wrong",anchor,events,after.head)
])assert.throws(invalid);
console.log("QUORUM_GUARD_PASS 19 rejected, distinct operators, withdrawal, rotation, historical dispatch retained");
