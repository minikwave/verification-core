import { checkCaptureUse } from "./capture-use.js";
export { createCaptureLedger } from "./capture-use.js";

function nonempty(v){return typeof v==="string"&&v.trim().length>0}

function own(o,k){return o!==null&&typeof o==="object"&&Object.prototype.hasOwnProperty.call(o,k)}

function result(status,profile,checks){return {status,mayContinue:status==="PASS",profileId:typeof profile?.id==="string"?profile.id:null,profileVersion:typeof profile?.version==="string"?profile.version:null,checks}}

function check(id,required,status,reason){return {id,required,status,reason}}

function verifyOutcome({execution,profile,evidence}={}){
  const checks=[];
  if(!profile||!nonempty(profile.id)||!nonempty(profile.version)||!Array.isArray(profile.checks)||!profile.checks.length){
    return result("BLOCK",profile,[check("profile",true,"FAIL","Invalid or empty profile")]);
  }
  const ids=new Set(["profile","execution","delivery"]);
  for(const c of profile.checks){
    if(!c||!nonempty(c.id)||ids.has(c.id)||typeof c.validate!=="function"||(c.required!==undefined&&typeof c.required!=="boolean")){
      return result("BLOCK",profile,[check("profile",true,"FAIL","Invalid or duplicate check definition")]);
    }
    ids.add(c.id);
  }
  if(!profile.checks.some(c=>c.required!==false)) return result("BLOCK",profile,[check("profile",true,"FAIL","At least one required check is necessary")]);
  if(execution?.status!=="succeeded"){
    const failed=execution?.status==="failed"||execution?.status==="cancelled";
    return result(failed?"BLOCK":"REVIEW",profile,[check("execution",true,failed?"FAIL":"UNKNOWN",failed?"Execution did not succeed":"Execution outcome not established")]);
  }
  checks.push(check("execution",true,"PASS","Execution reports success"));
  const output=execution.output;
  const hasError=own(output,"error")&&output.error!==null&&output.error!==undefined&&output.error!==false&&output.error!=="";
  if(output===null||output===undefined||hasError||(own(output,"ok")&&output.ok===false)||(own(output,"isError")&&output.isError===true)){
    checks.push(check("delivery",true,"FAIL","Missing output or explicit delivery failure"));
    return result("BLOCK",profile,checks);
  }
  checks.push(check("delivery",true,"PASS","No explicit delivery failure"));
  for(const c of profile.checks){
    let verdict;
    try{verdict=c.validate({output,evidence});}catch{verdict=undefined;}
    const s=verdict===true?"PASS":verdict===false?"FAIL":"UNKNOWN";
    checks.push(check(c.id,c.required!==false,s,s==="PASS"?"Condition satisfied":s==="FAIL"?"Condition not satisfied":"Condition not established"));
  }
  return result(checks.some(c=>c.required&&c.status==="FAIL")?"BLOCK":checks.some(c=>c.required&&c.status==="UNKNOWN")?"REVIEW":"PASS",profile,checks);
}

function evidenceCheck(id,key,validate){
  if(!nonempty(key)||typeof validate!=="function") throw new TypeError("Evidence key and validator are required");
  return {id,required:true,validate:({evidence})=>own(evidence,key)?validate(evidence[key]):false};
}

function validAmount(value) {
  return typeof value?.amountMinor === "string" && /^(0|[1-9]\d*)$/.test(value.amountMinor)
    && typeof value.currency === "string" && /^[A-Z]{3,12}$/.test(value.currency);
}

function requireExpectedAmount(expected) {
  if (!validAmount(expected)) throw new TypeError("Expected amount must be a canonical integer string and currency");
}

function exactAmountCheck(id, key, expected) {
  requireExpectedAmount(expected);
  const { amountMinor, currency } = expected;
  return evidenceCheck(id, key, value => validAmount(value) && value.amountMinor === amountMinor && value.currency === currency);
}

function decideCapture(input, currency, policy = "receipt-or-payment", context) {
  if (policy !== "receipt-or-payment" && policy !== "receipt-only") {
    throw new RangeError("Expected receipt-or-payment or receipt-only");
  }
  const { expectedAmountMinor, expectedTransactionId, receipt, payment } = input;
  requireExpectedAmount({ amountMinor: expectedAmountMinor, currency });
  const amount = receipt?.amountMinor ?? receipt?.capturedAmountMinor
    ?? (policy === "receipt-or-payment" ? payment?.amountMinor : undefined);
  const records = [receipt, payment].filter(record => record != null);
  const checkUse = context !== undefined || records.some(record => own(record, "evidenceId") || own(record, "issuedAtMs"));
  const checks = [
    evidenceCheck("receipt", "receipt", value => value != null && typeof value === "object" && !Array.isArray(value)),
    evidenceCheck("amount", "amount", value => value === expectedAmountMinor),
  ];

  // Only fully unlabelled v1 inputs use the caller's existing binding guarantee.
  if (checkUse || own(input, "expectedTransactionId") || records.some(record => own(record, "transactionId") || own(record, "currency"))) {
    checks.push(
      evidenceCheck("transactionId", "records", items =>
        nonempty(expectedTransactionId) && items.every(item => own(item, "transactionId") && item.transactionId === expectedTransactionId)),
      evidenceCheck("currency", "records", items =>
        items.every(item => own(item, "currency") && item.currency === currency)),
    );
  }

  const decision = verifyOutcome({
    execution: { status: "succeeded", output: { ok: true } },
    profile: { id: "post-capture", version: "1", checks },
    evidence: { receipt, amount, records },
  });
  const failedChecks = decision.checks.filter(check => check.status !== "PASS").map(check => check.id).sort();
  if (checkUse) return checkCaptureUse(input, currency, policy, records, context, failedChecks);
  return { mayContinue: decision.mayContinue, failedChecks };
}

export { verifyOutcome, evidenceCheck, exactAmountCheck, decideCapture };

export { createAdjustmentLedger } from "./adjustments.js";
