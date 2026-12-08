import {verifyOutcome,evidenceCheck} from "../src/index.js";
const profile={id:"summary",version:"1",checks:[{id:"schema",validate:({output})=>typeof output?.summary==="string"&&output.summary.length>0},evidenceCheck("source","source",v=>v?.verified===true)]};
for(const evidence of [{source:{verified:true}},{}]) {
  console.log(verifyOutcome({execution:{status:"succeeded",output:{summary:"Synthetic example"}},profile,evidence}));
}
