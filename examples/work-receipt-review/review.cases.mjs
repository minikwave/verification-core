import {test} from "node:test";
import assert from "node:assert/strict";
import {createCaptureLedger} from "@minikwave/verification-core";
import {encodePaymentRequiredHeader,decodePaymentRequiredHeader,encodePaymentResponseHeader} from "@x402/core/http";
import {review} from "./review.mjs";
import {sample,nowMs} from "./fixture.mjs";
const cases=[
  ["all match",()=>{},"MATCHED"],
  ["receipt amount missing",x=>delete x.receipt.amountAtomic,"CHECK_PAYMENT","MATCHED"],
  ["quote cannot supply missing paid amount",x=>{delete x.receipt.amountAtomic;delete x.payment.amountAtomic},"CHECK_PAYMENT"],
  ["payment and receipt disagree",x=>x.payment.amountAtomic="20001","CHECK_PAYMENT"],
  ["payment lacks finality",x=>x.payment.confirmed=false,"CHECK_PAYMENT"],
  ["response amount contradicts exact offer",x=>x.responseHeader=encodePaymentResponseHeader({
    network:x.order.network,payer:x.order.payer,transaction:x.order.sourceTxHash,success:true,amount:"20001"
  }),"CHECK_PAYMENT"],
  ["response contains an error",x=>x.responseHeader=encodePaymentResponseHeader({
    network:x.order.network,payer:x.order.payer,transaction:x.order.sourceTxHash,success:true,errorReason:"invalid"
  }),"CHECK_PAYMENT"],
  ["wrong network",x=>x.payment.network="eip155:1","CHECK_PAYMENT"],
  ["other payee",x=>x.receipt.payTo=x.order.payer,"CHECK_PAYMENT"],
  ["same currency but another asset",x=>x.payment.asset=x.order.payer,"CHECK_PAYMENT"],
  ["other transaction",x=>x.receipt.transaction="0x"+"b".repeat(64),"CHECK_PAYMENT"],
  ["wrong receipt request",x=>x.receipt.requestId="unrelated","CHECK_PAYMENT"],
  ["stale evidence",x=>x.receipt.issuedAtMs-=900000,"CHECK_PAYMENT"],
  ["duplicate offer",x=>{let d=decodePaymentRequiredHeader(x.requiredHeader);d.accepts.push(d.accepts[0]);x.requiredHeader=encodePaymentRequiredHeader(d)},"CHECK_PAYMENT"],
  ["provider reports failure",x=>x.responseHeader=encodePaymentResponseHeader({network:x.order.network,transaction:x.order.sourceTxHash,success:false,payer:x.order.payer}),"CHECK_PAYMENT"],
  ["corrupt header",x=>x.requiredHeader="not-base64","CHECK_PAYMENT"],
  ["delivery absent",x=>delete x.delivery,"RECOVER_DELIVERY"],
  ["charged but provider returned 402",x=>x.delivery.status=402,"RECOVER_DELIVERY"],
  ["result modified",x=>x.delivery.bytes="different","RECOVER_DELIVERY"],
  ["work rejected",x=>x.work.accepted=false,"RECOVER_DELIVERY"],
  ["wrong work order",x=>x.work.requestId="other","RECOVER_DELIVERY"],
  ["no proof",x=>delete x.anchor,"CHECK_SETTLEMENT"],
  ["anchor is source transaction",x=>x.anchor.txHash=x.settlement.txHash=x.order.sourceTxHash,"CHECK_SETTLEMENT"],
  ["invalid batch",x=>x.settlement.batchId=x.anchor.batchId=" ","CHECK_SETTLEMENT"],
  ["wrong batch",x=>x.anchor.batchId="batch-8","CHECK_SETTLEMENT"],
  ["wrong anchored receipt",x=>x.anchor.receiptId="receipt-2","CHECK_SETTLEMENT"],
  ["inclusion does not imply closed",x=>x.settlement.closed=false,"CHECK_SETTLEMENT"],
  ["disputed",x=>x.settlement.disputed=true,"CHECK_SETTLEMENT"],
  ["reversed",x=>x.settlement.reversed=true,"CHECK_SETTLEMENT"],
];
for(const policy of ["receipt-only","receipt-or-payment"]){
  for(const [name,edit,strict,fallback] of cases)test(policy+" / "+name,()=>{
    const x=sample();edit(x);const r=review(x,{policy,nowMs,ledger:createCaptureLedger()});
    assert.equal(r.state,policy==="receipt-only"?strict:fallback??strict);
    assert.deepEqual([r.canCharge,r.canRefund,r.canReleaseEscrow],[false,false,false]);
  });
  test(policy+" / recover delivery, then stop reuse",()=>{
    const opts={policy,nowMs,ledger:createCaptureLedger()};
    const x=sample();delete x.delivery;
    assert.equal(review(x,opts).state,"RECOVER_DELIVERY");
    assert.equal(review(sample(),opts).state,"REUSE_RESULT");
    const other=sample("job-002");other.receipt.id="other";other.settlement.receiptId=other.anchor.receiptId="other";
    const refused=review(other,opts);
    assert.equal(refused.state,"CHECK_PAYMENT");assert(refused.payment.reasons.includes("duplicateEvidence"));
  });
}
