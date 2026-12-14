import {test} from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync} from "node:crypto";
import {createCaptureLedger} from "@minikwave/verification-core";
import {sample,nowMs} from "./fixture.mjs";
import {reviewSigned} from "./signed.mjs";
import {signed,pin} from "./merchant.mjs";
const other=generateKeyPairSync("ed25519");
const options=policy=>({ledger:createCaptureLedger(),nowMs,policy});
for(const policy of ["receipt-only","receipt-or-payment"]){
  const judge=x=>reviewSigned(x,options(policy),pin);
  test(policy+" / minimal signed payload has no amount",()=>{
    const result=judge(signed());
    assert.equal(result.state,policy==="receipt-only"?"CHECK_PAYMENT":"MATCHED");
    assert.equal(result.payment.status,policy==="receipt-only"?"REVIEW":"PASS");
  });
  for(const [name,params,status] of [
    ["unsigned response",null,"REVIEW"],
    ["signed without transaction",{edit:p=>delete p.transaction},"REVIEW"],
    ["valid signature by a different key",{key:other.privateKey},"BLOCK"],
    ["wrong kid",{kid:"did:web:other.invalid#test"},"BLOCK"],
    ["modified compact payload",{tamper:true},"BLOCK"],
    ["wrong URL",{edit:p=>p.resourceUrl+="/other"},"BLOCK"],
    ["wrong payer",{edit:p=>p.payer=sample().order.payTo},"BLOCK"],
    ["wrong transaction",{edit:p=>p.transaction=sample().anchor.txHash},"BLOCK"],
    ["wrong ledger amount",{ledgerEdit:x=>x.receipt.amountAtomic="1"},"BLOCK"],
    ["no independent payment",{ledgerEdit:x=>delete x.payment},"REVIEW"]
  ])test(policy+" / "+name,()=>{
    const r=judge(params?signed(params):sample());
    assert.equal(r.payment.status,status);
    assert.equal(r.state,"CHECK_PAYMENT");assert.equal(r.use,"unclaimed");
  });
}
test("accepted signature does not attest delivered work",()=>{
  const opts=options("receipt-or-payment");
  const x=signed({ledgerEdit:x=>delete x.delivery});
  assert.equal(reviewSigned(x,opts,pin).state,"RECOVER_DELIVERY");
  assert.equal(reviewSigned(signed(),opts,pin).state,"REUSE_RESULT");
});
