// Offline verification of a recovery checkpoint and its ordered successors.
// A pinned issuer controls key changes and withdrawals. Votes are independent
// signatures by named operators, never by a caller-supplied list of IDs.
import {createHash,createPublicKey,sign,verify} from "node:crypto";
import {authenticate,fingerprint} from "./approval-outbox.mjs";

export const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const must=ok=>{if(!ok)throw Error("Approval history held");};
const bytes=data=>Buffer.from("verification-core/approval-change/v1\n"+JSON.stringify(data));
export const signed=(key,data)=>sign(null,bytes(data),key).toString("base64");
function keyFor(pem){
  const key=createPublicKey(pem);
  must(key.asymmetricKeyType==="ed25519");
  return key;
}
function valid(pem,data,sig){
  must(typeof sig==="string"&&verify(null,bytes(data),keyFor(pem),Buffer.from(sig,"base64")));
}
export const vote=(plan,actor,epoch,index,key)=>({
  kind:"approve",actor,epoch,index,
  proof:signed(key,["vote",digest(plan),actor,epoch,index])
});
export const amendment=(key,plan,previous,events)=>{
  const data={plan:digest(plan),previous,events};
  return {...data,signature:signed(key,data)};
};

// The checkpoint MUST come from the independently retained high-water mark.
// A previous valid prefix is not proof that there was no later revocation.
export function replay(envelope,run,anchor,entries,checkpoint){
  const plan=authenticate(envelope,run,anchor);
  const operators=new Map(),used=new Set();
  function enroll(actor,epoch,pem){
    must(typeof actor==="string"&&/^[a-z][a-z0-9_-]{0,63}$/.test(actor)&&
      actor!==plan.actor&&Number.isSafeInteger(epoch)&&epoch===(operators.get(actor)?.epoch??0)+1);
    const id=fingerprint(keyFor(pem));
    must(!used.has(id)&&id!==anchor);used.add(id);
    operators.set(actor,{epoch,pem});
  }
  const {members,threshold}=plan.policy;
  must(Array.isArray(members)&&Number.isSafeInteger(threshold)&&threshold>=2&&threshold<=members.length);
  for(const m of members)enroll(m.actor,1,m.pem);
  const statuses=plan.inputs.map(()=>({votes:new Map(),revoked:false,sealed:false}));
  const sequence=[];
  const enough=s=>[...s.votes].filter(([actor,n])=>operators.get(actor)?.epoch===n).length>=threshold;
  let head=digest(envelope);
  for(const item of entries){
    must(item.previous===head);
    if(item.kind==="fence"){
      const s=statuses[item.index];
      must(Number.isInteger(item.index)&&s&&!s.sealed&&!s.revoked&&enough(s)&&
        item.op===plan.inputs[item.index].operationId&&Number.isSafeInteger(item.at)&&
        item.at>=plan.approvedAt&&item.at<plan.expires);
      s.sealed=true;sequence.push(item.index);
    }else{
      const {signature,...data}=item;
      must(data.plan===digest(plan)&&Array.isArray(data.events)&&data.events.length>0);
      valid(envelope.signer,data,signature);
      for(const event of data.events){
        const {kind,actor,epoch,index}=event;
        if(kind==="rotate"){
          must(operators.has(actor));enroll(actor,epoch,event.pem);continue;
        }
        const s=statuses[index];
        must(Number.isInteger(index)&&s&&!s.sealed&&!s.revoked);
        if(kind==="withdraw"){
          must(typeof event.reason==="string"&&event.reason.trim().length>=4);
          s.revoked=true;continue;
        }
        const member=operators.get(actor);
        must(kind==="approve"&&member&&member.epoch===epoch);
        valid(member.pem,["vote",digest(plan),actor,epoch,index],event.proof);
        must(s.votes.get(actor)!==epoch);
        s.votes.set(actor,epoch);
      }
    }
    head=digest(item);
  }
  must(head===checkpoint);
  const states=statuses.map(s=>s.sealed?"fenced":s.revoked?"withdrawn":enough(s)?"ready":"insufficient");
  return {plan,states,sequence,head};
}
