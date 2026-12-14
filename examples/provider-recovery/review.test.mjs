import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {reviewRecovery} from "./review.mjs";

const {fixture,cases}=JSON.parse(readFileSync(new URL("cases.json",import.meta.url),"utf8"));
for(const scenario of cases){
  for(const policy of ["receipt-only","receipt-or-payment"]){
    test(policy+" / "+scenario.id,()=>{
      const sample=structuredClone(fixture);
      for(const [path,value] of Object.entries(scenario.patch)){
        const [field,key]=path.split(".");
        if(key) sample[field][key]=value;
        else sample[field]=value;
      }
      const expected=scenario.expected[policy];
      const result=reviewRecovery(sample,policy);
      assert.equal(result.status,expected);
      assert.equal(result.dispatch,false);
      assert.equal(result.next,{PASS:"READ_EXISTING",REVIEW:"RECONCILE",BLOCK:"QUARANTINE"}[expected]);
      assert.equal(result.reasons.length===0,expected==="PASS");
      assert.deepEqual(reviewRecovery(sample,policy),result);
    });
  }
}
