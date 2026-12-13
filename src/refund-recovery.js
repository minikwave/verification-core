// Offline procedure for one missed, independently established provider failure.
// Host trust: current provider statement, two live grants and a durable external
// reservation. No prompting, provider writes, bank instructions or in-place repair.
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { openSync, closeSync, readSync, fsyncSync, copyFileSync, constants,
  existsSync, linkSync, unlinkSync, chmodSync, lstatSync } from "node:fs";
import { assertRefundLedger, verifyRefundSnapshot } from "./refund-integrity.js";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const id = v => typeof v === "string" && !!v.trim() && !v.includes("\0");
function requireTrue(test) {
  if (!test) throw Object.assign(Error("Refund recovery held"),{code:"ERR_RECOVERY_HELD"});
}
const standalone = path => ["-wal","-shm","-journal"].every(ext=>!existsSync(path+ext));
function fingerprint(path) {
  requireTrue(lstatSync(path).isFile() && standalone(path));
  const h = createHash("sha256"), buf = Buffer.alloc(65536), fd = openSync(path,"r");
  try {
    for (let n; (n=readSync(fd,buf))>0;) h.update(buf.subarray(0,n));
    return h.digest("hex");
  } finally { closeSync(fd); }
}
const fresh = (now,at) => Number.isSafeInteger(at) && at >= 0 && at <= now && now-at < 300000;
function time(host) {
  const n = (host.clock ?? Date.now)();
  requireTrue(Number.isSafeInteger(n) && n>=0);
  return n;
}

export function planRefundRecovery(file, host) {
  const source = fingerprint(file);
  const s = host.readVerifiedStatement();
  const now = time(host);
  requireTrue(id(host.epoch) && id(host.merchant) && s?.merchant===host.merchant && s.complete===true &&
    id(s.reference) && fresh(now,s.observedAt) && Array.isArray(s.refunds) && s.refunds.length>0);
  const db = new DatabaseSync(file,{readOnly:true});
  try {
    db.exec("BEGIN");
    requireTrue(db.prepare("PRAGMA integrity_check").get().integrity_check==="ok" &&
      !db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger'").get());
    let over = false;
    try { assertRefundLedger(db); } catch (e) {
      if (e.code !== "ERR_REFUND_QUARANTINED" || e.reason !== "refunds exceed payment") throw e;
      over = true;
    }
    requireTrue(over);
    const ctx = db.prepare("SELECT context FROM rw_orders WHERE payment=?").get(s.transactionId);
    requireTrue(ctx);
    const order = JSON.parse(ctx.context);
    requireTrue(["orderId","transactionId","currency","paidMinor"].every(k=>s[k]===order[k]));
    const jobs = db.prepare("SELECT * FROM rw_jobs WHERE order_id=? ORDER BY op").all(order.orderId);
    const byId = new Map(s.refunds.map(r=>[r.refundId,r]));
    requireTrue(jobs.length===s.refunds.length && jobs.length===byId.size);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='ap_requests'").get())
      requireTrue(!db.prepare("SELECT 1 FROM ap_requests a JOIN rw_jobs j ON a.op=j.op WHERE j.order_id=?").get(order.orderId));
    let failure, total=0n;
    const evidence = [];
    for (const j of jobs) {
      const r = byId.get(j.refund), amount = JSON.parse(j.payload).amountMinor;
      requireTrue(j.status==="succeeded" && !j.problem && r?.operationId===j.op &&
        r.amountMinor===amount && r.currency===order.currency && r.transactionId===order.transactionId &&
        r.evidenceId===j.evidence && r.adjustmentId===j.adjustment);
      total+=BigInt(amount);
      evidence.push([j.op,j.refund,j.evidence,j.adjustment,amount,r.status]);
      if (r.status==="failed") {
        requireTrue(!failure && id(r.failureId) && id(r.reason) &&
          Number.isSafeInteger(r.failedAt) && r.failedAt>=0 && r.failedAt<=s.observedAt &&
          !db.prepare("SELECT 1 FROM rw_jobs WHERE failure=?").get(r.failureId));
        failure = {op:j.op, refundId:j.refund, amount, failureId:r.failureId, reason:r.reason, failedAt:r.failedAt};
      } else requireTrue(r.status==="succeeded" && r.failureId==null && r.reason==null && r.failedAt==null);
    }
    requireTrue(failure && total>BigInt(order.paidMinor) && total-BigInt(failure.amount)<=BigInt(order.paidMinor));
    const net = String(total-BigInt(failure.amount));
    requireTrue(s.netMinor===net && source===fingerprint(file));
    const plan = {merchant:host.merchant,epoch:host.epoch,source,reference:s.reference,
      orderId:order.orderId,transactionId:order.transactionId,currency:order.currency,
      paidMinor:order.paidMinor,priorMinor:String(total),netMinor:net, ...failure, evidence:hash(evidence)};
    return Object.freeze({...plan,digest:hash(plan)});
  } finally { db.close(); }
}

export function releaseRefundCopy(file, destination, digest, host) {
  const target = resolve(destination);
  requireTrue(!existsSync(target) && standalone(target));
  const plan = planRefundRecovery(file,host);
  requireTrue(plan.digest===digest);
  const tmp = target+"."+randomUUID();
  copyFileSync(file,tmp,constants.COPYFILE_EXCL);
  try {
    chmodSync(tmp,0o600);
    requireTrue(fingerprint(tmp)===plan.source);
    const db = new DatabaseSync(tmp);
    try {
      db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
      const run=(sql,...args)=>db.prepare(sql).run(...args);
      requireTrue(run("UPDATE rw_jobs SET status='failed',failure=?,reason=?,version=version+1 WHERE op=? AND status='succeeded'",
        plan.failureId,plan.reason,plan.op).changes===1);
      run("INSERT INTO rw_entries VALUES(?,'reversal',?,?)",plan.op,"-"+plan.amount,plan.failedAt);
      run("INSERT INTO rw_cases(op,reason,opened) VALUES(?,'failed',?) ON CONFLICT(op) DO UPDATE SET reason='failed',opened=excluded.opened,owner=NULL,resolved=NULL",plan.op,plan.failedAt);
      run("INSERT INTO rw_history(op,at,event) VALUES(?,?,?)",plan.op,plan.failedAt,"external-failure:"+plan.digest);
      assertRefundLedger(db);
      db.exec("COMMIT");
    } finally { db.close(); }
    verifyRefundSnapshot(tmp);
    const fd=openSync(tmp,"r+");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    const copy=fingerprint(tmp);
    requireTrue(planRefundRecovery(file,host).digest===digest);
    const grants=["reviewer","approver"].map(role=>host.liveApproval(role,digest));
    const now=time(host);
    requireTrue(grants.every((a,i)=>a?.role===(i?"approver":"reviewer") && a.digest===digest &&
      a.approved===true && a.active===true && fresh(now,a.at) && id(a.actor) && id(a.session)));
    const [maker,checker]=grants;
    requireTrue(maker.actor!==checker.actor && maker.session!==checker.session && maker.at<=checker.at);
    // Do not derive this identity from a timestamp, approval, epoch or file path.
    const key=hash(["missed-refund-failure-v1",plan.merchant,plan.transactionId,plan.refundId]);
    const binding=hash([target,digest,copy,maker.actor,checker.actor]);
    const status=host.claimOnce(Object.freeze({key,binding,digest,copy,reviewer:maker.actor,approver:checker.actor}));
    requireTrue(status==="first" || status==="resume");
    requireTrue(fingerprint(file)===plan.source && fingerprint(tmp)===copy && standalone(target));
    linkSync(tmp,target);
    return {digest,copy,key,netMinor:plan.netMinor};
  } finally { unlinkSync(tmp); }
}
