import {decideCapture, verifyOutcome} from "@minikwave/verification-core";

const present=value=>typeof value==="string" && value.length>0 && value.trim()===value;
const scope=["provider","account","orderId","transactionId","currency"];
const amount=value=>present(value) && /^[1-9][0-9]*$/.test(value);
const hex=value=>typeof value==="string" && /^[a-f0-9]{64}$/.test(value);

// Read-only recovery after a possible debit. These inputs must already be
// authenticated. A separate durable store owns the claim and completion.
export function reviewRecovery({order, receipt, payment, snapshot, checkpoint},policy){
  const checks=[];
  const check=(id,value)=>checks.push({id,validate:()=>value});
  const trusted=order && scope.every(key=>present(order[key])) &&
    /^[A-Z]{3}$/.test(order.currency) && amount(order.amountMinor) && hex(order.sha256);
  check("order",!!trusted);
  check("policy",["receipt-only","receipt-or-payment"].includes(policy));
  function compare(id,actual,wanted){
    check(id,actual==null || wanted==null ? null : actual===wanted);
  }
  for(const [source,row] of [["receipt",receipt],["payment",payment]]){
    if(row==null) continue;
    for(const key of scope) compare(source+"."+key,row[key],order?.[key]);
    // Stricter than amount selection alone. No positive contradiction
    // may be hidden by a matching preferred field or by policy fallback.
    for(const key of ["amountMinor","capturedAmountMinor"]){
      if(row[key]!=null) compare(source+"."+key,row[key],order?.amountMinor);
    }
  }
  check("receipt.present",receipt==null?null:true);
  check("payment.present",payment==null?null:true);
  check("captured",payment?.state==null || ["unknown","pending","not_found"].includes(payment.state)
    ? null : payment.state==="captured");
  compare("refunded",payment?.refundedMinor,"0");
  compare("disputed",payment?.disputed,false);
  compare("snapshot.order",snapshot?.orderId,order?.orderId);
  compare("snapshot.digest",snapshot?.sha256,order?.sha256);
  check("checkpoint",checkpoint==null?null:present(checkpoint));
  compare("snapshot.checkpoint",snapshot?.checkpoint,checkpoint);

  // Use only normalized amount/identity fields. This audit performs no
  // first-use reservation and must never consume or reissue a receipt.
  const normalized=row=>({
    currency:row.currency,transactionId:row.transactionId,
    amountMinor:row.amountMinor,capturedAmountMinor:row.capturedAmountMinor,
  });
  const bound=row=>scope.every(key=>present(row?.[key]));
  if(trusted && bound(receipt) && bound(payment) && ["receipt-only","receipt-or-payment"].includes(policy)){
    const hasAmount=receipt.amountMinor!=null || receipt.capturedAmountMinor!=null ||
      (policy==="receipt-or-payment" && payment.amountMinor!=null);
    check("amount.policy",hasAmount?decideCapture({
      expectedAmountMinor:order.amountMinor,expectedTransactionId:order.transactionId,
      receipt:normalized(receipt),payment:normalized(payment),
    },order.currency,policy).mayContinue:null);
  } else check("amount.policy",null);

  const verdict=verifyOutcome({execution:{status:"succeeded",output:{reviewed:true}},
    profile:{id:"recovery.provider",version:"1",checks}});
  return {status:verdict.status,dispatch:false,
    next:verdict.mayContinue?"READ_EXISTING":verdict.status==="BLOCK"?"QUARANTINE":"RECONCILE",
    reasons:verdict.checks.filter(c=>c.status!=="PASS").map(c=>c.id)};
}
