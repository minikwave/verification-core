// Standalone offline checks. No provider credentials or network.
import assert from "node:assert/strict";
import {generateKeyPairSync,sign,createHash} from "node:crypto";
import {verifyReceipt,compareArchive,release} from "./witness-client.mjs";

const {privateKey,publicKey}=generateKeyPairSync("ed25519");
const pub=Buffer.from(publicKey.export({format:"jwk"}).x,"base64url").toString("base64");
const run="qa-ledger",nonce="fresh-challenge",blob="ciphertext";
const digest=createHash("sha256").update(blob).digest("hex");
const message=JSON.stringify(["vc-witness-1",nonce,run,5,digest,2]);
const signature=sign(null,Buffer.from(message),privateKey).toString("base64");
const ack={pub,blob,signature,revision:5,version:2};
const latest=verifyReceipt(ack,run,nonce);
assert.equal(compareArchive(ack,latest),"current");
assert.equal(compareArchive(null,latest),"missing");
assert.equal(compareArchive({...ack,revision:2},latest),"rollback");
assert.equal(compareArchive({...ack,blob:blob+"!"},latest),"corrupt");
assert.throws(()=>compareArchive({...ack,revision:6},latest));
for(const patch of [{revision:4},{version:1},{blob:"stale"},{signature:""},{pub:""}])
  assert.throws(()=>verifyReceipt({...ack,...patch},run,nonce));
assert.throws(()=>verifyReceipt(ack,run+"2",nonce));
assert.throws(()=>verifyReceipt(ack,run,"old-challenge"));

assert.deepEqual(await release(async()=>latest,4,blob),latest);
for(const changed of [{blob:"other"},{revision:6},{version:1},{publicHash:"changed"}]){
  let calls=0;
  await assert.rejects(release(async()=>++calls===1?latest:{...latest,...changed},4,blob));
}
await assert.rejects(release(async()=>{throw Error("offline");},4,blob));
await assert.rejects(release(async()=>latest,2,blob));
console.log("WITNESS_PASS signed nonce, digest, scope, rollback, rotation, stale writer, lost response held");

await import("./witness-transport.mjs");
