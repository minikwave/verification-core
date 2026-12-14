// MIT. Read-only integration test for independently exported order evidence.
// Raw provider records must be authenticated and normalized by the caller.
import { verifyOutcome } from "@minikwave/verification-core";
import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";

const fields = ["orderId","intentId","jobId","executionId","receiptId","chainId",
  "txHash","amountMinor","currency","deliverableSha256"];
const unique = ["orderId","jobId","executionId","receiptId","txHash"];
const plain = value => !!value && typeof value === "object" && !Array.isArray(value);
const id = value => typeof value === "string" && /^[A-Za-z0-9._:/-]{1,160}$/.test(value);
function valid(key, value) {
  if (key === "amountMinor") return typeof value === "string" && /^[1-9][0-9]{0,39}$/.test(value);
  if (key === "currency") return typeof value === "string" && /^[A-Z][A-Z0-9]{1,11}$/.test(value);
  if (key === "txHash") return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value) && !/^0x0{64}$/.test(value);
  if (key === "deliverableSha256") return typeof value === "string" && /^[0-9a-fA-F]{64}$/.test(value) && !/^0{64}$/.test(value);
  return id(value);
}
function norm(k,v) {
  return (k==="txHash" || k==="deliverableSha256") && typeof v==="string" ? v.toLowerCase() : v;
}
function frequency(rows) {
  const map = new Map();
  for (const r of rows) for (const field of unique) {
    if (valid(field,r[field])) {
      const token=field+"="+norm(field,r[field]);
      map.set(token,(map.get(token)??0)+1);
    }
  }
  return r => unique.some(k=>valid(k,r[k]) && map.get(k+"="+norm(k,r[k]))>1);
}

export function checkOrders(register, exportFile, nowMs = Date.now()) {
  const orders=register?.orders, reads=exportFile?.reads;
  if (register?.schema!=="orders/v1" || exportFile?.schema!=="reads/v1" ||
      !["test","live"].includes(register?.environment) || !Array.isArray(orders) || !orders.length ||
      !Array.isArray(reads) || orders.length>1000 || reads.length>1000 ||
      !orders.every(r=>plain(r) && fields.every(k=>valid(k,r[k]))) ||
      !reads.every(r=>plain(r) && id(r.orderId)) || !Number.isSafeInteger(nowMs)) {
    throw new Error("INVALID_EXPORT");
  }
  const repeatedOrder=frequency(orders), repeatedRead=frequency(reads);
  const byOrder=new Map(reads.map(r=>[r.orderId,r]));
  const known=new Set(orders.map(r=>r.orderId));
  const extra=reads.filter(r=>!known.has(r.orderId)).length;
  const results=orders.map((order,index)=>{
    const r=byOrder.get(order.orderId)??{};
    const checks = {
      uniqueBinding: !repeatedOrder(order) && !repeatedRead(r),
      environment: r.environment == null ? null : r.environment===register.environment,
      references: r.references==="PASS" ? true : r.references==="BLOCK" ? false : null,
    };
    for(const key of fields) {
      checks[key]=r[key]==null ? null :
        valid(key,r[key]) && norm(key,r[key])===norm(key,order[key]);
    }
    const at=r.observedAtMs;
    checks.fresh=Number.isSafeInteger(at) && at<=nowMs && nowMs-at<=300000 ? true : null;
    const decision=verifyOutcome({execution:{status:"succeeded",output:{checked:true}},
      profile:{id:"partner.order.readback",version:"1",
        checks:Object.entries(checks).map(([id,v])=>({id,validate:()=>v}))}});
    const ids=status=>decision.checks.filter(c=>c.status===status).map(c=>c.id);
    return {row:index+1,status:decision.status,conflicts:ids("FAIL"),missing:ids("UNKNOWN")};
  });
  const status=extra || results.some(r=>r.status==="BLOCK") ? "BLOCK" :
    results.some(r=>r.status==="REVIEW") ? "REVIEW" : "PASS";
  return {schema:"order-review/v1", environment:register.environment, status, extra,
    results,canCharge:false,canComplete:false,canRetry:false};
}

export function loadPair(paths) {
  if (paths.length!==2) throw new Error("TWO_FILES_REQUIRED");
  const [a,b]=paths.map(p=>statSync(p));
  if (!a.isFile() || !b.isFile() || (a.dev===b.dev && a.ino===b.ino) ||
      Math.max(a.size,b.size)>4194304) throw new Error("INVALID_FILES");
  return paths.map(p=>JSON.parse(readFileSync(p,"utf8").replace(/^\uFEFF/,"")));
}
export function run(fn, paths) {
  try {
    const [orders,reads]=loadPair(paths);
    const report=fn(orders,reads);
    console.log(JSON.stringify(report));
    return report.status==="PASS"?0:report.status==="REVIEW"?2:3;
  } catch {
    console.error("Invalid order evidence. Check the two input files and schema.");
    return 1;
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  process.exitCode=run(checkOrders,process.argv.slice(2));
}
