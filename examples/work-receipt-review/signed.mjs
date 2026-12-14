// Narrow, offline x402 offer-receipt JWS profile for the synthetic example.
// The service URL, kid and Ed25519 public key are pinned outside the payment response.
// No DID discovery, EIP-712, wallet, escrow or network operation is implemented.
import {verify} from "node:crypto";
import {decodePaymentResponseHeader} from "@x402/core/http";
import {review} from "./review.mjs";

const object=v=>v!==null && typeof v==="object" && !Array.isArray(v);
function readSegment(seg){
  if(!/^[A-Za-z0-9_-]+$/.test(seg)) throw Error("invalid encoding");
  const bytes=Buffer.from(seg,"base64url");
  if(bytes.toString("base64url")!==seg) throw Error("non-canonical encoding");
  return bytes;
}
const asJSON=seg=>JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(readSegment(seg)));
function checkArtifact(artifact,pin){
  if(!object(artifact) || artifact.format!=="jws" || "payload" in artifact ||
     typeof artifact.signature!=="string" || artifact.signature.length>8192) throw Error("bad envelope");
  const segments=artifact.signature.split(".");
  if(segments.length!==3) throw Error("bad compact encoding");
  const [h,b,s]=segments;
  const header=asJSON(h);
  if(!object(header) || Object.keys(header).some(key=>!["alg","kid"].includes(key)) ||
     header.alg!=="EdDSA" || typeof header.kid!=="string" || !header.kid.startsWith("did:") ||
     header.kid!==pin.kid || pin.publicKey.type!=="public" || pin.publicKey.asymmetricKeyType!=="ed25519" ||
     !verify(null,Buffer.from(h+"."+b),pin.publicKey,readSegment(s))) throw Error("bad signer");
  const p=asJSON(b);
  if(!object(p) || Object.keys(p).some(key=>!["version","network","resourceUrl","payer","issuedAt","transaction"].includes(key)) ||
     p.version!==1 || !Number.isSafeInteger(p.issuedAt*1000) || typeof p.issuedAt!=="number" ||
     !Number.isInteger(p.issuedAt) || p.issuedAt<=0 || p.resourceUrl!==pin.resourceUrl)
    throw Error("unsupported payload");
  return p;
}
export function reviewSigned(x,options,pin){
  // The normalized receipt here comes from a separate ledger. It needs a
  // trusted request/receipt association and a transaction matching the JWS.
  // The signed receipt does not attest this service's internal requestId.
  let payload;
  const stop=(status,cause)=>({payment:{status,reasons:[cause]},delivery:null,settlement:null,
    state:"CHECK_PAYMENT",use:"unclaimed",canCharge:false,canRefund:false,canReleaseEscrow:false});
  try {
    const r=decodePaymentResponseHeader(x.responseHeader);
    const artifact=r?.extensions?.["offer-receipt"]?.info?.receipt;
    if(!artifact)return stop("REVIEW","signedReceiptMissing");
    payload=checkArtifact(artifact,pin);
  }catch{return stop("BLOCK","untrustedReceipt")}
  if(payload.resourceUrl!==x.order.resource || payload.network!==x.order.network ||
     payload.payer!==x.order.payer) return stop("BLOCK","wrongContext");
  if(payload.transaction===undefined)return stop("REVIEW","signedTransactionMissing");
  if(payload.transaction!==x.order.sourceTxHash)return stop("BLOCK","wrongSignedTransaction");
  if(!x.receipt)return stop("REVIEW","ledgerReceiptMissing");
  // A standard v1 JWS contains no amount. Even if our internal receipt
  // carries a price, only a separately confirmed payment can supply it.
  if(x.receipt.amountAtomic!=null && x.receipt.amountAtomic!==x.order.amountAtomic)
    return stop("BLOCK","conflictingLedgerAmount");
  return review({...x,receipt:{...x.receipt,amountAtomic:undefined,issuedAtMs:payload.issuedAt*1000}},options);
}
