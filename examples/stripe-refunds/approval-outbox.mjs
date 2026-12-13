// Independent authority for approved test refunds. Use a dedicated PostgreSQL
// client on a separate failure domain. Never recreate absent authority on restore.
import {createHash,createPublicKey,sign,verify} from "node:crypto";
import {reconcile} from "./journal.mjs";

const tag="verification-core/refund-approvals/v1\n";
const digest=s=>createHash("sha256").update(s).digest("hex");
const check=ok=>{if(!ok)throw Error("Approval held");};
export const fingerprint=key=>digest(key.export({type:"spki",format:"der"}));

export function authorize(plan,privateKey){
  const payload=JSON.stringify(plan);
  const publicKey=createPublicKey(privateKey);
  check(publicKey.asymmetricKeyType==="ed25519");
  return {payload,signature:sign(null,Buffer.from(tag+payload),privateKey).toString("base64"),
    signer:publicKey.export({type:"spki",format:"pem"}).toString()};
}

export function authenticate(envelope,run,anchor){
  const publicKey=createPublicKey(envelope.signer);
  check(publicKey.asymmetricKeyType==="ed25519"&&fingerprint(publicKey)===anchor&&
    verify(null,Buffer.from(tag+envelope.payload),publicKey,Buffer.from(envelope.signature,"base64")));
  const p=JSON.parse(envelope.payload);
  check(p.run===run&&p.merchant&&p.actor&&p.version===1&&p.scope==="stripe-test"&&
    Number.isSafeInteger(p.approvedAt)&&Number.isSafeInteger(p.expires)&&p.expires>p.approvedAt&&
    Array.isArray(p.inputs)&&p.inputs.length===p.count&&p.count>0&&p.count<=32);
  const order=p.order;
  check(/^pi_[A-Za-z0-9]+$/.test(order.transactionId)&&/^ch_[A-Za-z0-9]+$/.test(order.charge)&&
    /^[A-Z]{3}$/.test(order.currency)&&/^[1-9]\d*$/.test(order.paidMinor));
  const ids=new Set();let total=0n;
  for(const input of p.inputs){
    const r=input.receipt;
    check(input.action==="refund"&&r?.action==="refund"&&r.orderId===order.orderId&&
      r.transactionId===order.transactionId&&r.currency===order.currency&&
      r.adjustmentId===input.adjustmentId&&r.amountMinor===input.amountMinor&&
      typeof input.amountMinor==="string"&&/^[1-9]\d*$/.test(input.amountMinor));
    for(const id of [input.operationId,input.adjustmentId,r.evidenceId]){
      check(typeof id==="string"&&/^[A-Za-z0-9_-]{1,180}$/.test(id)&&!ids.has(id));ids.add(id);
    }
    total+=BigInt(input.amountMinor);
  }
  check(total<=BigInt(order.paidMinor));
  return p;
}

// Provider absence by itself NEVER authorizes a send. Every sealed attempt
// must match a successful provider record first, even after a long outage.
export function inspectApprovals(plan,states,history,now=Date.now()){
  check(Array.isArray(states)&&states.length===plan.count);
  const confirmed=[],ready=[];
  for(const [i,input] of plan.inputs.entries()){
    const state=states[i];
    check(state?.ordinal===i&&state.op===input.operationId&&["ready","fenced"].includes(state.phase));
    if(state.phase==="ready")ready.push(i);else confirmed.push(input);
  }
  check(reconcile(plan.order,confirmed.map(input=>({input})),history)&&
    history.refunds.every(r=>!r.failure_reason&&!r.failure_balance_transaction));
  if(ready.length)check(Number.isSafeInteger(now)&&plan.approvedAt<=now&&now<plan.expires);
  return {confirmed,ready};
}

export async function provisionApprovals(client){
  await client.query(`CREATE SCHEMA IF NOT EXISTS vc_approval_qa;
    CREATE TABLE IF NOT EXISTS vc_approval_qa.authorizations(
      run text PRIMARY KEY,payload text NOT NULL,signature text NOT NULL,signer text NOT NULL,
      created timestamptz NOT NULL DEFAULT clock_timestamp());
    CREATE TABLE IF NOT EXISTS vc_approval_qa.outbox(
      run text REFERENCES vc_approval_qa.authorizations,ordinal int NOT NULL,op text UNIQUE NOT NULL,
      phase text NOT NULL CHECK(phase IN ('ready','fenced')),attempted timestamptz,
      CHECK((phase='ready')=(attempted IS NULL)),PRIMARY KEY(run,ordinal));
    CREATE OR REPLACE FUNCTION vc_approval_qa.guard() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_TABLE_NAME='outbox' AND TG_OP='UPDATE' THEN
        IF OLD.phase='ready' AND NEW.phase='fenced' AND
          ROW(OLD.run,OLD.ordinal,OLD.op)=ROW(NEW.run,NEW.ordinal,NEW.op)
          THEN RETURN NEW; END IF;
      END IF;
      RAISE EXCEPTION 'immutable approval';
    END $$;
    DO $$
    BEGIN
      IF NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='vc_approval_qa.authorizations'::regclass AND tgname='immutable_approval') THEN
        CREATE TRIGGER immutable_approval BEFORE UPDATE OR DELETE ON vc_approval_qa.authorizations
          FOR EACH ROW EXECUTE FUNCTION vc_approval_qa.guard();
        CREATE TRIGGER immutable_fence BEFORE UPDATE OR DELETE ON vc_approval_qa.outbox
          FOR EACH ROW EXECUTE FUNCTION vc_approval_qa.guard();
        CREATE TRIGGER no_clear BEFORE TRUNCATE ON vc_approval_qa.authorizations
          FOR EACH STATEMENT EXECUTE FUNCTION vc_approval_qa.guard();
        CREATE TRIGGER no_clear BEFORE TRUNCATE ON vc_approval_qa.outbox
          FOR EACH STATEMENT EXECUTE FUNCTION vc_approval_qa.guard();
      END IF;
    END $$`);
}

export async function preserve(client,run,anchor,envelope){
  const plan=authenticate(envelope,run,anchor);
  await client.query("BEGIN");
  try{
    await client.query("INSERT INTO vc_approval_qa.authorizations(run,payload,signature,signer) VALUES($1,$2,$3,$4)",
      [run,envelope.payload,envelope.signature,envelope.signer]);
    for(const [i,input] of plan.inputs.entries()){
      await client.query("INSERT INTO vc_approval_qa.outbox(run,ordinal,op,phase) VALUES($1,$2,$3,'ready')",
        [run,i,input.operationId]);
    }
    await client.query("COMMIT");
  }catch(e){await client.query("ROLLBACK");throw e;}
}

export async function loadApproval(client,run,anchor){
  const env=(await client.query("SELECT payload,signature,signer FROM vc_approval_qa.authorizations WHERE run=$1",[run])).rows[0];
  check(env);
  const plan=authenticate(env,run,anchor);
  const states=(await client.query("SELECT ordinal,op,phase FROM vc_approval_qa.outbox WHERE run=$1 ORDER BY ordinal",[run])).rows;
  return {plan,states};
}

// Autocommit connection only. The fence must be durable before any HTTP call.
// A lost acknowledgement leaves a fence. Never automatically reset that fence.
export async function fence(client,plan,index){
  const result=await client.query(`UPDATE vc_approval_qa.outbox o SET phase='fenced',attempted=clock_timestamp()
    FROM vc_approval_qa.authorizations a WHERE o.run=$1 AND o.ordinal=$2 AND o.op=$3 AND o.phase='ready'
    AND a.run=o.run AND a.payload=$4
    AND clock_timestamp()>=to_timestamp($5::double precision/1000)
    AND clock_timestamp()<to_timestamp($6::double precision/1000) RETURNING o.op`,
    [plan.run,index,plan.inputs[index].operationId,JSON.stringify(plan),plan.approvedAt,plan.expires]);
  return result.rowCount===1;
}

// Caller freezes normal dispatch, restores both candidates and holds an
// exclusive run lock. Refresh both authorities before sending each remaining
// item. A stale or incomplete view leaves all work on hold, never inferred.
export async function recoverUnsent({client,run,anchor,provider,verifyCandidates}){
  let sent=0;
  for(let pass=0;pass<=32;pass++){
    const {plan,states}=await loadApproval(client,run,anchor);
    const history=await provider.read(plan.order,true);
    const {confirmed,ready}=inspectApprovals(plan,states,history);
    await verifyCandidates({plan,confirmed,history});
    if(!ready.length)return {sent,history,plan};
    const index=ready[0];
    check(await fence(client,plan,index));
    await provider.send(plan.order,plan.inputs[index]);
    sent++;
  }
  throw Error("Approval held");
}
