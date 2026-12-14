// Synthetic evidence adapter. No wallet, signing, RPC or payment calls.
// The caller supplies authenticated records via separate trusted readers.
// Decode is not signature verification. All verdicts are advisory.
import {createHash} from "node:crypto";
import {decodePaymentRequiredHeader, decodePaymentResponseHeader} from "@x402/core/http";
import {decideCapture, verifyOutcome} from "@minikwave/verification-core";

export const sha = value => createHash("sha256").update(value).digest("hex");
const hash = v => typeof v==="string" && /^0x[0-9a-f]{64}$/.test(v);
const money = v => typeof v==="string" && /^[1-9][0-9]*$/.test(v);
const field = (actual, expected) => actual == null ? null : actual===expected;
function verify(id, checks) {
  return verifyOutcome({execution:{status:"succeeded",output:{checked:true}},
    profile:{id,version:"1",checks:Object.entries(checks).map(([id,value])=>({id,validate:()=>value}))}});
}
function report(verdict) {
  return {status:verdict.status, reasons:verdict.checks.filter(x=>x.status!=="PASS").map(x=>x.id)};
}

// This example supports exactly one fixed-price EVM offer.
// Never use the amount in a challenge to populate a missing receipt field.
export function review({order,requiredHeader,responseHeader,payment,receipt,delivery,work,settlement,anchor},
                       {ledger,nowMs,policy="receipt-only"}) {
  if(!ledger || !Number.isSafeInteger(nowMs) || nowMs<0 ||
     !["receipt-only","receipt-or-payment"].includes(policy)) throw Error("Explicit ledger, time and supported policy required");
  let required, response, malformed=false;
  try {
    if(requiredHeader) required=decodePaymentRequiredHeader(requiredHeader);
    if(responseHeader) response=decodePaymentResponseHeader(responseHeader);
  } catch {malformed=true}
  const offer=required?.accepts?.[0];
  const sourceTx=order.sourceTxHash;
  const assessment=verify("example.x402.price-and-source",{
    encoding:!malformed,
    trustedOrder:typeof order.requestId==="string" && order.requestId.trim().length>0 &&
      /^eip155:[1-9][0-9]*$/.test(order.network) && /^[A-Z]{3,12}$/.test(order.currency) &&
      [order.asset,order.payTo,order.payer].every(v=>/^0x[0-9a-f]{40}$/.test(v)),
    challenge:required?required.x402Version===2 && required.accepts?.length===1 && offer?.scheme==="exact":null,
    request:field(required?.resource?.url,order.resource),
    amount:money(order.amountAtomic) && field(offer?.amount,order.amountAtomic),
    network:field(offer?.network,order.network),
    asset:field(offer?.asset,order.asset),recipient:field(offer?.payTo,order.payTo),
    source:hash(sourceTx) && field(response?.transaction,sourceTx),
    responseNetwork:field(response?.network,order.network),
    responseAmount:response?.amount===undefined || response.amount===order.amountAtomic,
    responseErrors:response?.errorReason===undefined && response?.errorMessage===undefined,
    payer:field(response?.payer,order.payer),settled:field(response?.success,true),
    receiptId:receipt==null?null:typeof receipt.id==="string" && receipt.id.trim().length>0,
    receiptRequest:field(receipt?.requestId,order.requestId),
    receiptNetwork:field(receipt?.network,order.network),
    receiptAsset:field(receipt?.asset,order.asset),
    receiptPayee:field(receipt?.payTo,order.payTo),
    receiptTx:field(receipt?.transaction,sourceTx),
    receiptCurrency:field(receipt?.currency,order.currency),
    receiptAmount:receipt?.amountAtomic==null ? (policy==="receipt-only"?null:true)
      : receipt.amountAtomic===order.amountAtomic,
    independentRecord:payment?field(payment.confirmed,true):null,
    paymentNetwork:field(payment?.network,order.network),
    paymentAmount:field(payment?.amountAtomic,order.amountAtomic),
    paymentCurrency:field(payment?.currency,order.currency),
    paymentAsset:field(payment?.asset,order.asset),
    paymentTx:field(payment?.transaction,sourceTx),
    paymentPayer:field(payment?.payer,order.payer),
    paymentPayee:field(payment?.payTo,order.payTo),
  });
  const result=verify("example.delivery",{
    http:field(delivery?.status,200),
    request:field(delivery?.requestId,order.requestId),
    workOrder:field(work?.requestId,order.requestId),
    accepted:field(work?.accepted,true),
    content:delivery?.bytes==null || work?.outputSHA256==null ? null :
      typeof delivery.bytes==="string" && delivery.bytes.trim().length>0 && sha(delivery.bytes)===work.outputSHA256,
  });
  // These are normalized observations from an independent verifier. Neither
  // a block height nor receipt inclusion is proof that a merchant was paid.
  const close=verify("example.settlement-review",{
    receipt:field(settlement?.receiptId,receipt?.id),order:field(settlement?.requestId,order.requestId),
    origin:field(settlement?.sourceTxHash,sourceTx), credited:field(settlement?.closed,true),
    noDispute:field(settlement?.disputed,false),noReversal:field(settlement?.reversed,false),
    batch:typeof settlement?.batchId==="string" && settlement.batchId.trim()?field(anchor?.batchId,settlement.batchId):null,
    anchorNetwork:field(anchor?.network,"eip155:42472"),
    anchorTx:!settlement?.txHash ? null : hash(settlement.txHash) && settlement.txHash!==sourceTx &&
      field(anchor?.txHash,settlement.txHash),
    includedReceipt:field(anchor?.receiptId,receipt?.id),inclusion:field(anchor?.proofVerified,true),
  });
  let paymentResult=report(assessment);
  let use="unclaimed";
  if(assessment.mayContinue){
    const record=(row,id)=>({amountMinor:row.amountAtomic,currency:row.currency,transactionId:row.transaction,
      evidenceId:id,issuedAtMs:row.issuedAtMs});
    const decision=decideCapture({
      expectedAmountMinor:order.amountAtomic,expectedTransactionId:sourceTx,
      receipt:record(receipt,"receipt:"+receipt.id),
      payment:record(payment,"chain:"+order.network+":"+sourceTx)
    },order.currency,policy,{ledger,nowMs,maxAgeMs:300000,operationId:JSON.stringify([order.requestId,order.network,order.asset,order.resource,order.payTo,order.payer])});
    use=decision.use;
    if(!decision.mayContinue)paymentResult={status:"BLOCK",reasons:decision.failedChecks};
  }
  const deliveryResult=report(result),settlementResult=report(close);
  const state=paymentResult.status!=="PASS"?"CHECK_PAYMENT":
    !result.mayContinue?"RECOVER_DELIVERY":
    !close.mayContinue?"CHECK_SETTLEMENT":use==="retry"?"REUSE_RESULT":"MATCHED";
  return {payment:paymentResult,delivery:deliveryResult,settlement:settlementResult,use,state,
    canCharge:false,canRefund:false,canReleaseEscrow:false};
}
