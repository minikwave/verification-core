import {generateKeyPairSync} from "node:crypto";
import {authorize,fingerprint} from "./approval-outbox.mjs";
import {vote,amendment,digest} from "./approval-policy.mjs";

const make=()=>generateKeyPairSync("ed25519");
const pem=pair=>pair.publicKey.export({type:"spki",format:"pem"}).toString();
// Synthetic issuer and approvers exist only in this process.
export function fixture(scope){
  const issuer=make(),alice=make(),next=make(),bob=make(),carol=make();
  const policy={threshold:2,members:[["alice",alice],["bob",bob],["carol",carol]]
    .map(([actor,key])=>({actor,pem:pem(key)}))};
  const plan={...scope,policy};
  const envelope=authorize(plan,issuer.privateKey);
  const a=i=>vote(plan,"alice",1,i,alice.privateKey);
  const b=i=>vote(plan,"bob",1,i,bob.privateKey);
  const renewed=i=>vote(plan,"alice",2,i,next.privateKey);
  const sign=(head,events)=>amendment(issuer.privateKey,plan,head,events);
  const initial=sign(digest(envelope),[a(0),b(0),a(1),b(1),a(2),b(2),a(3),a(4),b(4),b(5),a(6),b(6)]);
  const rotate={kind:"rotate",actor:"alice",epoch:2,pem:pem(next)};
  const withdraw={kind:"withdraw",index:4,reason:"Duplicate request withdrawn"};
  const changes=head=>sign(head,[rotate,renewed(1),renewed(2),renewed(3),b(3),renewed(4),withdraw]);
  return {envelope,anchor:fingerprint(issuer.publicKey),initial,changes,
    tests:{a,b,renewed,sign,rotate,withdraw}};
}
