// Run with node walkthrough.mjs. All examples use synthetic merchant keys.
// Nothing except the deterministic verdicts is printed.
import {createCaptureLedger} from "@minikwave/verification-core";
import {signed,pin} from "./merchant.mjs";
import {reviewSigned} from "./signed.mjs";
import {sample,nowMs} from "./fixture.mjs";
import {review} from "./review.mjs";
import {pathToFileURL} from "node:url";

export function walkthrough(){
  const runs=[];
  for (const policy of ["receipt-only","receipt-or-payment"]) {
    const next=(id,data,ledger=createCaptureLedger(),normalized=false)=>{
      const opts={ledger,nowMs,policy};
      const result=normalized?review(data,opts):reviewSigned(data,opts,pin);
      runs.push({id,policy,source:normalized?"ledger":"signed",...result});
    };
    next("signed-only",signed());
    next("no-transfer",signed({edit:p=>delete p.transaction}));
    next("signature-changed",signed({tamper:true}));
    next("amount-conflict",signed({ledgerEdit:x=>x.payment.amountAtomic="10000"}));
    const row=(id,edit,ledger,requestId)=>{
      const x=sample(requestId);
      edit(x);
      next(id,x,ledger,true);
    };
    const ledger=createCaptureLedger();
    row("lost",x=>delete x.delivery,ledger);
    row("restored",()=>{},ledger);
    row("reused",()=>{},ledger,"job-002");
    row("changed",x=>x.delivery.bytes="unexpected output");
    row("missing-proof",x=>delete x.anchor);
    row("disputed",x=>x.settlement.disputed=true);
    row("complete",()=>{});
  }
  return runs;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  console.log(JSON.stringify(walkthrough(),null,2));
}
