import {createHash,createHmac,createPublicKey,randomBytes,timingSafeEqual,verify} from "node:crypto";

const check=ok=>{if(!ok)throw Error("Witness held");};
const sha=value=>createHash("sha256").update(value).digest("hex");

// Signed replies are bound to a fresh nonce. The channel secret is installed
// outside both archives. A signature on an old checkpoint alone never suffices.
export function verifyReceipt(receipt,run,nonce){
  const {revision,blob,pub,version,signature}=receipt;
  check(Number.isSafeInteger(revision)&&revision>0&&Number.isSafeInteger(version)&&version>0&&
    typeof blob==="string"&&typeof pub==="string");
  const message=JSON.stringify(["vc-witness-1",nonce,run,revision,sha(blob),version]);
  const publicKey=createPublicKey({key:{kty:"OKP",crv:"Ed25519",x:Buffer.from(pub,"base64").toString("base64url")},format:"jwk"});
  check(verify(null,Buffer.from(message),publicKey,Buffer.from(signature,"base64")));
  return {revision,blob,version,publicHash:sha(pub)};
}

export function witness({host,secret,run}){
  check(/^[a-z0-9-]+\.railway\.internal$/.test(host)&&/^[A-F0-9]{64}$/.test(secret));
  const mac=(purpose,s)=>createHmac("sha256",secret).update(purpose+"\n"+s).digest();
  return async function checkpoint(input={}){
    const nonce=randomBytes(20).toString("hex");
    const body=JSON.stringify({...input,nonce,run,at:Date.now()});
    const res=await fetch("http://"+host+":8093/checkpoint",{method:"POST",body,
      redirect:"error",signal:AbortSignal.timeout(13000),headers:{"X-Auth":mac("request",body).toString("hex")}});
    if(res.status===409)throw Error("Stale witness");
    check(res.ok);
    const raw=await res.text(),proof=Buffer.from(res.headers.get("x-auth")??"","hex");
    check(proof.length===32&&timingSafeEqual(proof,mac("reply",nonce+"\n"+raw)));
    const result=verifyReceipt(JSON.parse(raw),run,nonce);
    if(input.blob!==undefined)check(result.blob===input.blob&&result.revision===input.expected+1);
    return result;
  };
}

export function compareArchive(copy,latest){
  if(!copy)return "missing";
  if(copy.revision<latest.revision)return "rollback";
  if(copy.revision>latest.revision)throw Error("Witness behind");
  return copy.blob===latest.blob?"current":"corrupt";
}

// A checkpoint cannot be released until the remote CAS commits. On an
// interrupted attempt the external high-water mark points to a hold.
export async function release(checkpoint,expected,blob,rotate=false){
  const ack=await checkpoint({expected,blob,rotate});
  const latest=await checkpoint();
  check(ack.revision===expected+1&&latest.revision===ack.revision&&latest.blob===blob&&
    latest.version===ack.version&&latest.publicHash===ack.publicHash);
  return latest;
}
