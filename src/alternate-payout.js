import { assertRefundLedger, refundGuard } from "./refund-integrity.js";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { forbidden } from "./sqlite-approval.js";

const digest = fields => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const id = s => typeof s === "string" && s.trim() === s && !!s && s.length <= 256 &&
  s.isWellFormed() && !s.includes("\0");
const ttl = 300000;
const fresh = (now, at) => Number.isSafeInteger(at) && at >= 0 && now >= at && now - at < ttl;
const identical = (actual, expected) => actual && Object.keys(expected).every(k => actual[k] === expected[k]);

// The host supplies authenticated identities, provider evidence and a durable
// write-once registry OUTSIDE the volume's restore boundary. No payment I/O.
export function openSqlitePayoutReview(filename, authority) {
  if (!id(filename) || filename === ":memory:" || !id(authority?.epoch) ||
      !["resolveOperator","isSessionActive","verifyFailure","claimOnce","lookupPayment"]
        .every(k => typeof authority[k] === "function")) throw TypeError("Missing payout authority");
  const { epoch, clock = Date.now } = authority;
  const db = new DatabaseSync(filename);
  const one = (sql,...args) => db.prepare(sql).get(...args);
  const run = (sql,...args) => db.prepare(sql).run(...args);
  try {
    if (!one("PRAGMA database_list").file || !one("SELECT 1 FROM sqlite_master WHERE name='rw_jobs'"))
      throw Error("Open an existing refund watch");
    db.exec(`
      PRAGMA busy_timeout=10000;
      PRAGMA synchronous=FULL;
      BEGIN IMMEDIATE;
    `);
    assertRefundLedger(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS ap_requests(
        id TEXT PRIMARY KEY, op TEXT NOT NULL, epoch TEXT NOT NULL, created INTEGER NOT NULL,
        intent TEXT NOT NULL, state TEXT NOT NULL, maker TEXT NOT NULL, maker_session TEXT NOT NULL,
        checker TEXT, checker_session TEXT
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS ap_active ON ap_requests(op)
        WHERE state NOT IN ('rejected','invalidated');
      CREATE TABLE IF NOT EXISTS ap_events(
        seq INTEGER PRIMARY KEY, proposal TEXT NOT NULL, actor TEXT NOT NULL,
        event TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS rw_alternate_settlements(
        op TEXT PRIMARY KEY, payment_ref TEXT UNIQUE NOT NULL, proposal TEXT UNIQUE NOT NULL, at INTEGER NOT NULL
      ) STRICT;
      COMMIT;
    `);
  } catch (e) { db.close(); throw e; }

  const guard = refundGuard(db);
  function atomic(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      guard.verify();
      const now = clock();
      if (!Number.isSafeInteger(now) || now < 0) throw Error("Invalid clock");
      const v = fn(now);
      guard.verify();
      db.exec("COMMIT");
      return v;
    } catch (e) {
      guard.invalidate();
      if (db.isTransaction) db.exec("ROLLBACK");
      throw e;
    }
  }
  function session(operatorId, sessionId, role) {
    if (!id(operatorId) || !id(sessionId) ||
        authority.isSessionActive({operatorId, sessionId, role}) !== true) forbidden();
  }
  function who(token, role) {
    if (!id(token)) forbidden();
    const user = authority.resolveOperator(token);
    if (user?.role !== role) forbidden();
    session(user.operatorId, user.sessionId, role);
    return user;
  }
  function bound(op, owner) {
    const job = one(`SELECT j.*,c.owner FROM rw_jobs j JOIN rw_cases c ON c.op=j.op
      WHERE j.op=? AND c.resolved IS NULL AND c.reason='failed' AND j.status='failed'
      AND j.problem IS NULL AND j.failure IS NOT NULL AND j.refund IS NOT NULL`,op);
    if (!job || job.owner !== owner) forbidden();
    const i = JSON.parse(job.payload);
    const { transactionId, orderId, currency, evidenceId } = i.receipt;
    // This key is stable across restores, changed destinations and new approvals.
    return { key:digest(["alternate-v1", transactionId, job.refund]), operationId:op,
      adjustmentId:i.adjustmentId, transactionId, orderId, currency, amountMinor:i.amountMinor,
      refundId:job.refund, failureId:job.failure, evidenceId };
  }
  function validate(intent, owner, now) {
    if (!identical(intent, bound(intent.operationId, owner))) forbidden();
    // Resolve against an independent, authenticated source. Never trust a client flag.
    const proof = authority.verifyFailure(Object.freeze({...intent}));
    if (!identical(proof,intent) || proof.status !== "failed" || proof.eligible !== true ||
        !fresh(now,proof.verifiedAt)) forbidden();
  }
  function mark(p, actor, state, reason, now) {
    run("UPDATE ap_requests SET state=? WHERE id=?",state,p);
    run("INSERT INTO ap_events(proposal,actor,event,reason,at) VALUES(?,?,?,?,?)",p,actor,state,reason,now);
  }
  function request(p) {
    if (!id(p)) forbidden();
    const row = one("SELECT * FROM ap_requests WHERE id=?",p);
    if (!row) forbidden();
    return row;
  }
  function independent(row, user) {
    if (row.maker === user.operatorId || row.maker_session === user.sessionId) forbidden();
  }
  function valid(row, now) {
    if (row.epoch !== epoch || !fresh(now,row.created)) forbidden();
    session(row.maker,row.maker_session,"reviewer");
    const intent = JSON.parse(row.intent);
    validate(intent,row.maker,now);
    return Object.freeze(intent);
  }
  return Object.freeze({
    propose(op, credential, destinationRef, evidenceRef) {
      return atomic(now=>{
        const user = who(credential,"reviewer");
        if (!id(destinationRef) || !id(evidenceRef)) forbidden();
        const intent = { ...bound(op,user.operatorId), destinationRef, evidenceRef };
        validate(intent,user.operatorId,now);
        const prior = one("SELECT * FROM ap_requests WHERE op=? AND state NOT IN ('rejected','invalidated')",op);
        if (prior) {
          if (!["proposed","approved"].includes(prior.state) ||
              (prior.epoch === epoch && fresh(now,prior.created))) forbidden();
          mark(prior.id,user.operatorId,"invalidated","expired-or-restored",now);
        }
        const proposal = randomUUID();
        run(`INSERT INTO ap_requests(id,op,epoch,created,intent,state,maker,maker_session)
          VALUES(?,?,?,?,?,'proposed',?,?)`,proposal,op,epoch,now,JSON.stringify(intent),user.operatorId,user.sessionId);
        mark(proposal,user.operatorId,"proposed","failure-reviewed",now);
        return proposal;
      });
    },
    review(proposal, credential) {
      return atomic(now=>{
        const user=who(credential,"approver"), row=request(proposal);
        independent(row,user);
        if (row.state!=="proposed") forbidden();
        return valid(row,now);
      });
    },
    decide(proposal, credential, decision) {
      return atomic(now=>{
        const user=who(credential,"approver"), row=request(proposal);
        independent(row,user);
        if (!["approve","reject"].includes(decision) || row.state!=="proposed") forbidden();
        if (decision==="approve") valid(row,now);
        run("UPDATE ap_requests SET checker=?,checker_session=? WHERE id=?",user.operatorId,user.sessionId,proposal);
        const state = decision==="approve" ? "approved" : "rejected";
        mark(proposal,user.operatorId,state,decision==="approve"?"independent-check":"declined",now);
        return state;
      });
    },
    reserve(proposal, credential) {
      return atomic(now=>{
        const user=who(credential,"approver"), row=request(proposal);
        independent(row,user);
        if (row.checker!==user.operatorId || row.checker_session!==user.sessionId) forbidden();
        if (["reserved","reconcile","confirmed"].includes(row.state)) return { code:"replay", instruction:null };
        if (row.state!=="approved") forbidden();
        const intent=valid(row,now);
        // Never weaken this to a read followed by a write. An uncertain result
        // must not mint a second authorization, even if the local commit fails.
        let claimed = false;
        try { claimed = authority.claimOnce(intent) === "first"; } catch { /* unknown */ }
        const state=claimed?"reserved":"reconcile";
        mark(proposal,user.operatorId,state,claimed?"external-claim":"check-external-record",now);
        return { code:state, instruction:claimed?intent:null };
      });
    },
    confirm(proposal, credential) {
      return atomic(now=>{
        const user=who(credential,"reviewer"), row=request(proposal);
        if (row.maker!==user.operatorId) forbidden();
        if (row.state==="confirmed") return "confirmed";
        if (!["reserved","reconcile"].includes(row.state)) forbidden();
        const intent = Object.freeze(JSON.parse(row.intent));
        if (!identical(intent,bound(row.op,row.maker))) forbidden();
        const proof = authority.lookupPayment(intent.key);
        if (!identical(proof,intent) || proof.status!=="succeeded" || !id(proof.paymentRef) ||
            !fresh(now,proof.verifiedAt)) return "hold";
        run("INSERT INTO rw_alternate_settlements VALUES(?,?,?,?)",row.op,proof.paymentRef,proposal,now);
        run("UPDATE rw_cases SET resolved=? WHERE op=? AND resolved IS NULL",now,row.op);
        mark(proposal,user.operatorId,"confirmed","external-payment-matched",now);
        return "confirmed";
      });
    },
    history(op, credential) {
      return atomic(()=>{
        who(credential,"approver");
        return db.prepare(`SELECT e.*,a.intent FROM ap_events e JOIN ap_requests a ON e.proposal=a.id
          WHERE a.op=? ORDER BY e.seq`).all(op).map(x=>({...x,intent:JSON.parse(x.intent)}));
      });
    },
    close:()=>db.close(),
  });
}
