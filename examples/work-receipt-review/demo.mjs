import {createCaptureLedger} from "@minikwave/verification-core";
import {sample,nowMs} from "./fixture.mjs";
import {review} from "./review.mjs";
const rows=[];
for (const policy of ["receipt-only","receipt-or-payment"]){
  const options={ledger:createCaptureLedger(),nowMs,policy};
  for (const [label,edit] of [["amount omitted",x=>delete x.receipt.amountAtomic],
  ["no delivery",x=>delete x.delivery],["proof pending",x=>delete x.anchor],
  ["disputed",x=>x.settlement.disputed=true],["all matched",()=>{}]]){
    const x=sample();edit(x);
    rows.push({policy,label,...review(x,{...options,ledger:createCaptureLedger()})});
  }
  const request=sample();delete request.delivery;
  for(const [label,data] of [["delivery lost",request],["recovered",sample()],["reused",sample("job-002")]]){
    rows.push({policy,label,...review(data,options)});
  }
}
console.log(JSON.stringify(rows,null,2));
