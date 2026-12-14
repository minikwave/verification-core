import {generateKeyPairSync,sign} from "node:crypto";
import {decodePaymentResponseHeader,encodePaymentResponseHeader} from "@x402/core/http";
import {sample,nowMs} from "./fixture.mjs";
// Local synthetic merchant keys expire with this example process.
const issuer=generateKeyPairSync("ed25519");
export const pin={kid:"did:web:seller.invalid#test",resourceUrl:sample().order.resource,publicKey:issuer.publicKey};
const encode=data=>Buffer.from(JSON.stringify(data)).toString("base64url");
export function signed({edit=()=>{},key=issuer.privateKey,kid=pin.kid,tamper=false,ledgerEdit=()=>{}}={}){
  const x=sample();
  const res=decodePaymentResponseHeader(x.responseHeader);
  const payload={version:1,network:x.order.network,resourceUrl:x.order.resource,payer:x.order.payer,
    issuedAt:nowMs/1000-6,transaction:x.order.sourceTxHash};
  edit(payload);
  const header=encode({alg:"EdDSA",kid});
  const sig=sign(null,Buffer.from(header+"."+encode(payload)),key).toString("base64url");
  if(tamper)payload.issuedAt++;
  const receipt={format:"jws",signature:header+"."+encode(payload)+"."+sig};
  x.responseHeader=encodePaymentResponseHeader({...res,extensions:{"offer-receipt":{info:{receipt}}}});
  ledgerEdit(x);
  return x;
}
