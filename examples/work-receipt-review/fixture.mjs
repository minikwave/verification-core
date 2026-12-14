import {encodePaymentRequiredHeader,encodePaymentResponseHeader} from "@x402/core/http";
import {sha} from "./review.mjs";

export const nowMs=1800000000000;
const addr=c=>"0x"+c.repeat(40);
const tx=c=>"0x"+c.repeat(64);
export function sample(requestId="job-001"){
  const order={requestId,sourceTxHash:tx("a"),network:"eip155:42472",
    asset:addr("b"),payTo:addr("c"),payer:addr("d"),currency:"TEST",amountAtomic:"20000",
    resource:"https://seller.invalid/report"};
  const {network,asset,payTo,payer,amountAtomic,currency}=order;
  const requiredHeader=encodePaymentRequiredHeader({x402Version:2,resource:{url:order.resource},
    accepts:[{scheme:"exact",network,asset,payTo,amount:amountAtomic,maxTimeoutSeconds:60,extra:{}}]});
  const responseHeader=encodePaymentResponseHeader({network,success:true,payer,transaction:order.sourceTxHash});
  const shared={network,asset,payTo,transaction:order.sourceTxHash,currency,amountAtomic,issuedAtMs:nowMs-6000};
  const payment={...shared,payer,confirmed:true};
  const receipt={...shared,id:"receipt-1",requestId};
  const delivery={requestId,status:200,bytes:"report v1"};
  const work={requestId,accepted:true,outputSHA256:sha("report v1")};
  const settlement={requestId,receiptId:receipt.id,sourceTxHash:order.sourceTxHash,
    closed:true,disputed:false,reversed:false,batchId:"batch-7",txHash:tx("e")};
  const anchor={network:"eip155:42472",batchId:"batch-7",txHash:tx("e"),receiptId:receipt.id,proofVerified:true};
  return {order,requiredHeader,responseHeader,payment,receipt,delivery,work,settlement,anchor};
}
