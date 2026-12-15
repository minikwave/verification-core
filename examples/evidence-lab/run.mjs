// Explicitly run a separately reviewed build. Do not point this at untrusted directories.
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
import {compare} from "./compare.mjs";

if(process.argv.length !== 4 || process.argv[2] !== "--trusted-lab")
  throw Error("Provide --trusted-lab PATH to a reviewed build of Agent Payment Evidence Lab");
const root = resolve(process.argv[3]);
function fixture(name, hash){
  const path = resolve(root,"reports/examples/valid-synchronous",name+".json");
  const raw = readFileSync(path,"utf8").replaceAll("\r\n","\n");
  assert.equal(createHash("sha256").update(raw).digest("hex"),hash);
  return JSON.parse(raw);
}
const plan = fixture("verification-plan","1be2d5f386069317887edeb4f7fe92fd461e7e930d622453f477e0214aacc325");
const full = fixture("evidence-bundle","5a4789e8d9175b020e0995b609665006dc203d2e7bb6f04fea7303925f754ac7");
const load = name => import(pathToFileURL(resolve(root,"dist/src/"+name+".js")).href);
const {analyzeEvidence} = await load("engine/analyze");
const {sha256} = await load("security/digest");
for(const [removed,missing] of [
  [null,[]],
  ["http.response",["http-response-received","http-status","output-schema"]],
  ["x402.payment-verification",["payment-verified"]]
]){
  const bundle = {...full,artifacts:full.artifacts.filter(a=>a.kind!==removed)};
  assert.equal(bundle.artifacts.length,full.artifacts.length-Number(Boolean(removed)));
  const expected={planDigest:sha256(plan),bundleDigest:sha256(bundle),interactionId:plan.subject.interactionId};
  const report = await analyzeEvidence(plan,bundle);
  const result = compare(report,expected);
  assert.equal(result.observations,removed?"REVIEW":"PASS");
  assert.deepEqual(result.missing,missing);
  assert.equal(result.canMarkComplete,false);
  console.log(JSON.stringify({synthetic:true,removed,...result}));
}
