import {reconcile} from "./journal.mjs";

// Work from the order in which amounts were actually fenced, never from
// a filtered list of today's votes. A rotation cannot undo a prior refund.
export async function recoverApproved({authority,checkpoint,provider,project}){
  let sent=0;
  for(let pass=0;pass<=32;pass++){
    const view=await authority.read(checkpoint);
    const {plan,sequence,states}=view;
    const confirmed=sequence.map(i=>plan.inputs[i]);
    const history=await provider.read(plan.order,true);
    if(!reconcile(plan.order,confirmed.map(input=>({input})),history)||
      history.refunds.some(r=>r.failure_reason||r.failure_balance_transaction))
      throw Error("Unconfirmed provider history");
    const index=states.indexOf("ready");
    if(index!==-1&&(Date.now()<plan.approvedAt||Date.now()>=plan.expires))
      throw Error("Expired authority");
    await project({confirmed,history,plan});
    if(index===-1)return {view,history,sent};
    checkpoint=await authority.fence(view,index);
    await provider.send(plan.order,plan.inputs[index]);
    sent++;
  }
  throw Error("Recovery held");
}
