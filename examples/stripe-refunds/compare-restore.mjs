// Offline cuts of a test ledger. The recovery path has no provider write capability.
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { existsSync, linkSync, readFileSync } from "node:fs";
import { openSqliteRefundWatch, verifyRefundSnapshot } from "@minikwave/verification-core/sqlite";
import { observation } from "./lifecycle.mjs";
import { snapshot } from "./snapshot.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");
function check(ok) {
  if (!ok) throw Object.assign(new Error("Recovery requires review"), {code:"REVIEW"});
}

// Provision exactly once, in a trust domain unaffected by restoring the application file.
// A missing registry must not create a second opportunity to publish.
export function provisionRegistry(path) {
  check(!existsSync(path));
  const db=new DatabaseSync(path);
  try {
    db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE claim(payment TEXT UNIQUE NOT NULL, refund TEXT PRIMARY KEY,
        operation TEXT UNIQUE NOT NULL, candidate TEXT NOT NULL, source TEXT NOT NULL) STRICT;`);
  } finally {db.close();}
}
function tokens(merchant,job,refund) {
  const key=(type,id)=>digest(JSON.stringify([merchant,type,id]));
  return [key("payment",job.order.transactionId),key("refund",refund),key("operation",job.input.operationId)];
}
function reserve(registry,rows,copy,source) {
  check(existsSync(registry));
  const db=new DatabaseSync(registry);
  try {
    db.exec("PRAGMA busy_timeout=10000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
    check(db.prepare("PRAGMA integrity_check").get().integrity_check==="ok");
    const insert=db.prepare("INSERT OR IGNORE INTO claim VALUES(?,?,?,?,?)");
    for(const row of rows) {
      if(insert.run(...row,copy,source).changes!==1) {
        db.exec("ROLLBACK");
        return false;
      }
    }
    db.exec("COMMIT");
    return true;
  } finally {db.close();}
}

// Deliberately scoped to one refund per separate charge. Never infer from a total.
export async function restoreCompared({source, expected, target, registry, merchant, charges, read}) {
  check(typeof merchant==="string" && merchant.trim()!=="" && !existsSync(target));
  const stage=target+".staging";
  await snapshot(source,stage,expected);
  const watch=openSqliteRefundWatch(stage);
  const rows=[];
  let net=0;
  try {
    const jobs=watch.jobs();
    check(jobs.length>0 && jobs.length===charges.size);
    const start=Date.now();
    const proofs=[];
    for(const job of jobs) {
      const charge=charges.get(job.order.transactionId);
      check(/^ch_[a-zA-Z0-9]+$/.test(charge) && !job.problem);
      const history=await read({...job.order,charge});
      const proof=observation(job,charge,history);
      check(proof && ["succeeded","failed"].includes(proof.status) &&
        (!job.refund || job.refund===proof.refundId));
      proofs.push(proof);
      net+=history.charge.amount_refunded;
      rows.push(tokens(merchant,job,proof.refundId));
    }
    // Detect a previous recovery before adding any entries, then arbitrate
    // concurrent first attempts in one external write transaction below.
    const index=new DatabaseSync(registry,{readOnly:true});
    try {
      const seen=index.prepare("SELECT 1 FROM claim WHERE payment=? OR refund=? OR operation=?");
      if(rows.some(row=>seen.get(...row)))return {state:"blocked",count:rows.length};
    } finally { index.close(); }
    for (const [i,job] of jobs.entries()) {
      const proof=proofs[i];
      check(watch.observe(job.input.operationId,job.version,proof)===proof.status);
      check(watch.reserve(job.order,job.input)==="retry");
    }
    const totals=new Map();
    for(const e of watch.entries())totals.set(e.op,(totals.get(e.op)??0)+Number(e.minor));
    for(const p of proofs)check((totals.get(p.operationId)??0)===(p.status==="failed"?0:Number(p.amountMinor)));
    check(watch.entries().reduce((n,e)=>n+Number(e.minor),0)===net);
    check(Date.now()>=start && Date.now()-start<300000);
  } finally {watch.close();}
  const sealed=stage+".sealed";
  const copy=await snapshot(stage,sealed);
  check(verifyRefundSnapshot(sealed) && digest(readFileSync(source))===expected &&
    digest(readFileSync(sealed))===copy);
  // A post-commit interruption is held for investigation against the sealed digest.
  // Do not reissue on timeout and do not treat a prior reservation as delivery.
  if(!reserve(registry,rows,copy,expected))return {state:"blocked",count:rows.length};
  check(!["","-wal","-journal","-shm"].some(s=>existsSync(target+s)));
  linkSync(sealed,target);
  return {state:"published",count:rows.length,net};
}
