// Isolated test service. Only loopback can reach OpenBao. No public domain.
// This single-use fixture loses the recovery witness if its container exits.
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import {randomBytes,createHmac,createHash,timingSafeEqual,verify,createPublicKey} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
const secret=process.env.VC_WITNESS_AUTH;
if(!/^[A-F0-9]{64}$/.test(secret??""))throw Error("Missing witness authentication");
const token=randomBytes(32).toString("hex");
const server=spawn("bao",["server","-dev","-dev-listen-address=127.0.0.1:8200","-dev-root-token-id="+token],
 {env:{PATH:process.env.PATH,HOME:"/tmp",BAO_ADDR:"http://127.0.0.1:8200"},stdio:"ignore"});
server.on("exit",()=>{console.log("WITNESS_STOP");process.exit(1);});
const check=ok=>{if(!ok)throw Error("Rejected");};
async function api(path,input,missing=false){
  const res=await fetch("http://127.0.0.1:8200/v1/"+path,{method:input?"POST":"GET",
    signal:AbortSignal.timeout(7000),headers:{"X-Vault-Token":token,"Content-Type":"application/json"},
    body:input?JSON.stringify(input):undefined});
  if(missing&&res.status===404)return null;
  if(!res.ok)throw Error("bao-http-"+res.status);
  return res.status===204?null:(await res.json()).data;
}
const sha=s=>createHash("sha256").update(s).digest("hex");
const mac=(purpose,s)=>createHmac("sha256",secret).update(purpose+"\n"+s).digest();
const route="transit/keys/witness";
async function attest(nonce,run,revision,blob){
  const k=await api(route);
  check(k.exportable===false&&k.type==="ed25519");
  const version=k.latest_version;
  const pub=k.keys[version].public_key;
  const message=JSON.stringify(["vc-witness-1",nonce,run,revision,sha(blob),version]);
  const {signature}=await api("transit/sign/witness",{input:Buffer.from(message).toString("base64"),key_version:version});
  const parts=signature.split(":");
  check(parts[1]==="v"+version&&parts.length===3);
  const publicKey=createPublicKey({key:{kty:"OKP",crv:"Ed25519",x:Buffer.from(pub,"base64").toString("base64url")},format:"jwk"});
  check(verify(null,Buffer.from(message),publicKey,Buffer.from(parts[2],"base64")));
  return {revision,blob,version,pub,signature:parts[2]};
}
const nonces=new Set();
let stage="start";
try{
  for(let n=0;n<100;n++){
    try{if((await api("sys/mounts")).length!==0)break;}catch{await delay(120);}
  }
  stage="transit";await api("sys/mounts/transit",{type:"transit"});
  stage="history";await api("sys/mounts/archive",{type:"kv",options:{version:"2"}});
  stage="key";await api(route,{type:"ed25519",exportable:false});
  stage="proof";await attest("probe","probe",0,"");
  stage="storage";await api("archive/data/probe",{options:{cas:0},data:{blob:"test"}});
  check((await api("archive/data/probe")).data.blob==="test");
  console.log("WITNESS_READY OpenBao transit ed25519 non-exportable, KV v2 CAS");
}catch(e){console.log("WITNESS_HOLD",stage,/^bao-http-\d+$/.test(e.message)?e.message:"check");process.exit(1);}
createServer(async(req,res)=>{
  try{
    check(req.method==="POST"&&req.url==="/checkpoint");
    let raw="";for await(const b of req){raw+=b;check(raw.length<550000);}
    const proof=Buffer.from(req.headers["x-auth"]??"","hex");
    check(proof.length===32&&timingSafeEqual(proof,mac("request",raw)));
    const {run,nonce,blob,expected,rotate,at}=JSON.parse(raw);
    check(/^dr-[a-f0-9]{14}$/.test(run)&&/^[a-f0-9]{40}$/.test(nonce)&&Number.isSafeInteger(at)&&
      Math.abs(Date.now()-at)<60000&&!nonces.has(nonce)&&nonces.size<5000);
    nonces.add(nonce);
    const path="archive/data/"+run;
    const old=await api(path,undefined,true);
    if(blob!==undefined){
      check(typeof blob==="string"&&blob.length>40&&expected===(old?.metadata.version??0));
      // KV v2 CAS rejects a second writer even when requests arrive together.
      await api(path,{options:{cas:expected},data:{blob}});
      if(rotate===true){check(expected===4);await api(route+"/rotate",{});}
    }
    const state=await api(path);
    const reply=JSON.stringify(await attest(nonce,run,state.metadata.version,state.data.blob));
    res.writeHead(200,{"Content-Type":"application/json","X-Auth":mac("reply",nonce+"\n"+reply).toString("hex")});
    res.end(reply);
  }catch{res.writeHead(409);res.end("{}");}
}).listen(8093,"::");
