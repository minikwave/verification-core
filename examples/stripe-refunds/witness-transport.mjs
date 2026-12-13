// Offline transport and state-machine fault injection. All signing keys are ephemeral.
// This model simulates the server and tests the real authenticated witness client.
import assert from "node:assert/strict";
import {createHash,createHmac,generateKeyPairSync,randomBytes,sign} from "node:crypto";
import {compareArchive,release,witness} from "./witness-client.mjs";
const secret=randomBytes(32).toString("hex").toUpperCase();
const run="dr-00000000000001",host="fixture.railway.internal";
const mac=(purpose,s)=>createHmac("sha256",secret).update(purpose+"\n"+s).digest("hex");
const service=witness({secret,run,host});
const original=globalThis.fetch;
let revision=0,blob,version=1,fault,priorReply;
let pair=generateKeyPairSync("ed25519");
globalThis.fetch=async(url,{body,headers,redirect})=>{
  assert.equal(url,"http://"+host+":8093/checkpoint");
  assert.equal(redirect,"error");
  assert.equal(headers["X-Auth"],mac("request",body));
  const req=JSON.parse(body);
  if(fault==="unavailable")throw Error("witness down");
  if(req.blob!==undefined){
    if(req.expected!==revision)return new Response("{}",{status:409});
    revision++;
    blob=req.blob;
    if(req.rotate){pair=generateKeyPairSync("ed25519");version++;}
    if(fault==="lost-reply")throw Error("timeout");
  }
  const digest=createHash("sha256").update(blob).digest("hex");
  const msg=JSON.stringify(["vc-witness-1",req.nonce,run,revision,digest,version]);
  const signature=sign(null,Buffer.from(msg),pair.privateKey).toString("base64");
  const pub=Buffer.from(pair.publicKey.export({format:"jwk"}).x,"base64url").toString("base64");
  const raw=JSON.stringify({revision,version,blob,pub,signature});
  const proof=mac("reply",req.nonce+"\n"+raw);
  if(fault==="stale-reply")return new Response(priorReply.raw,{headers:{"X-Auth":priorReply.proof}});
  if(fault==="edited")return new Response(raw+" ",{headers:{"X-Auth":proof}});
  if(fault==="false-identity")return new Response(raw,{headers:{"X-Auth":"00".repeat(32)}});
  priorReply={raw,proof};
  return new Response(raw,{headers:{"X-Auth":proof}});
};
try{
  const one=await release(service,0,"baseline");
  const two=await release(service,1,"archive",true);
  assert.notEqual(one.publicHash,two.publicHash);
  assert.equal(compareArchive(one,two),"rollback");
  assert.equal(compareArchive({...two,blob:"archive-damaged"},two),"corrupt");
  assert.equal(compareArchive(two,await service()),"current");
  for(fault of ["stale-reply","edited","false-identity","unavailable"])await assert.rejects(service());
  fault=null;
  const race=await Promise.allSettled([release(service,2,"attempt-A"),release(service,2,"attempt-B")]);
  assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
  assert.equal((await service()).revision,3);
  let sends=0;
  async function issue(){
    await release(service,3,"attempt-marker");
    sends++;
  }
  fault="lost-reply";
  await assert.rejects(issue(),/timeout/);
  fault=null;
  await assert.rejects(issue(),/Stale witness/);
  assert.equal(sends,0);
  assert.equal((await service()).revision,4);
  assert.equal((await service()).blob,"attempt-marker");
  console.log("TRANSPORT_PASS offline client, 4 faults blocked, 1 of 2 writers, lost ack blocks blind resend");
}finally{globalThis.fetch=original;}
