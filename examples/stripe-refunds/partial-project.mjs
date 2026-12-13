// One trusted checkout, one currency, multiple successful partial refunds.
// Rebuild a local projection from a durable external record. Never send in this path.
import { reconcile } from "./journal.mjs";
import { createHash } from "node:crypto";

const hash=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
function check(ok){ if(!ok) throw Error("Reconciliation held"); }

export async function projectPartials({watch,order,inputs,history,registry,merchant}){
  check(typeof merchant==="string" && !!merchant.trim() && inputs.length>0);
  check(new Set(inputs.map(i=>i.receipt?.evidenceId)).size===inputs.length);
  check(new Set(inputs.map(i=>i.adjustmentId)).size===inputs.length);
  for(const input of inputs){
    const r=input.receipt;
    check(input.action==="refund" && r?.action==="refund" && r.orderId===order.orderId &&
      r.transactionId===order.transactionId && r.currency===order.currency && r.amountMinor===input.amountMinor &&
      r.adjustmentId===input.adjustmentId && [input.adjustmentId,r.evidenceId,input.operationId].every(v=>typeof v==="string"&&v.trim()));
  }
  const ids=reconcile(order,inputs.map(input=>({input})),history);
  check(ids && history.refunds.every(r=>!r.failure_reason && !r.failure_balance_transaction));
  const prior=watch.jobs();
  check(prior.length<=inputs.length);
  const rows=inputs.map((input,i)=>{
    const op=input.operationId, refund=ids.get(op);
    const expected={...input.receipt,operationId:op,refundId:refund,status:"succeeded"};
    const local=prior[i];
    if(local)check(!local.problem && local.order.transactionId===order.transactionId &&
      local.order.orderId===order.orderId && local.order.currency===order.currency && local.order.paidMinor===order.paidMinor &&
      ["unknown","succeeded"].includes(local.status) && (!local.refund || local.refund===refund) &&
      local.input.operationId===op && local.input.adjustmentId===input.adjustmentId &&
      local.input.receipt.evidenceId===input.receipt.evidenceId && local.input.amountMinor===input.amountMinor);
    return {op,expected,ref:{
      operation:hash([merchant,op]),payment:hash([merchant,order.transactionId]),
      refund:hash([merchant,refund]),evidence:hash([merchant,expected.evidenceId]),
      adjustment:hash([merchant,expected.adjustmentId]),amount:input.amountMinor,currency:order.currency
    }};
  });
  // The caller supplies authenticated requests. Require an exact per-refund
  // binding. The registry must commit all matches before the projection changes.
  const added=await registry.record(rows.map(x=>x.ref));
  let rebuilt=0;
  for(const [i,input] of inputs.entries()){
    if(prior[i]?.status==="succeeded")continue;
    const status=watch.reserve(order,input);
    check(status==="retry" || status==="reserved");
    const current=watch.jobs()[i];
    check(current.status==="unknown" && current.input.operationId===rows[i].op);
    check(watch.observe(rows[i].op,current.version,rows[i].expected)==="succeeded");
    rebuilt++;
  }
  const entries=watch.entries();
  check(entries.length===inputs.length && rows.every((r,i)=>entries.some(e=>
    e.kind==="refund" && e.op===r.op && e.minor===inputs[i].amountMinor)));
  const net=entries.reduce((a,e)=>a+BigInt(e.minor),0n);
  check(net===BigInt(history.charge.amount_refunded));
  return {added,reused:inputs.length-added,rebuilt,entries:entries.length,net:String(net)};
}
