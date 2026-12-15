import test from "node:test";
import assert from "node:assert/strict";
import {compare} from "../examples/evidence-lab/compare.mjs";
const expected={planDigest:"plan",bundleDigest:"bundle",interactionId:"case"};
const build=()=>({specVersion:"apel.verification-report/0.1",inputs:{...expected},subject:{interactionId:"case"},
  disclaimerCode:"EVIDENCE_ANALYSIS_ONLY",economicAction:"NOT_EVALUATED",
  claims:[...["payment-verified","settlement-boundary","http-response-received","http-status","output-schema"].map(id=>({id,status:"PROVEN"})),
    ...["response-bound-to-payment","obligation-fulfilled","onchain-settlement"].map(id=>({id,status:"UNKNOWN"}))]});

test("observation completeness has no economic authority",()=>{
  const r=compare(build(),expected);
  assert.equal(r.observations,"PASS");
  assert.deepEqual([r.canCharge,r.canReleaseEscrow,r.canMarkComplete],[false,false,false]);
});
test("missing claims require review and explicit negative observations block",()=>{
  const r=build();
  r.claims.shift();
  assert.equal(compare(r,expected).observations,"REVIEW");
  r.claims[1].status="NOT_PROVEN";
  assert.equal(compare(r,expected).observations,"BLOCK");
});
test("reject inconsistent scope, substituted reports and duplicate claims",()=>{
  for(const change of [r=>r.claims.push(r.claims[0]),r=>r.economicAction="ALLOW",r=>r.claims[0].status="maybe",
    r=>r.claims.at(-1).status="PROVEN",r=>r.inputs.planDigest="another",r=>r.inputs.bundleDigest="other",
    r=>r.subject.interactionId="other"]){
    const r=build();change(r);assert.throws(()=>compare(r,expected));
  }
});
