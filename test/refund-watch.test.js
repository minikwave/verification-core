import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openSqliteRefundWatch } from "@minikwave/verification-core/sqlite";

const day = 86400000;
const order = { orderId: "a", transactionId: "pay", currency: "USD", paidMinor: "1000" };
function input(name = "op", amountMinor = "300") {
  const action = "refund", adjustmentId = "adj-" + name;
  return { operationId: name, action, adjustmentId, amountMinor,
    receipt: { ...order, action, adjustmentId, amountMinor, evidenceId: "e-" + name } };
}
function proof(status, req = input()) {
  return { ...req.receipt, operationId: req.operationId, status, refundId: "r-" + req.operationId,
    ...(status === "failed" && { failureId: "txn", reason: "declined" }) };
}
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "rw-"));
  const file = join(dir, "watch.sqlite");
  let time = 0;
  const opened = [];
  const open = () => {
    const w = openSqliteRefundWatch(file, { clock: () => time });
    opened.push(w);
    return w;
  };
  t.after(() => {
    for (const w of opened) w.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const w = open();
  assert.equal(w.reserve(order, input()), "reserved");
  return { w, file, open, advance: ms => { time += ms; } };
}

test("a missing result is overdue at 24h and still open at 30d without another send", t => {
  const { w, open, advance } = setup(t);
  advance(day - 1);
  assert.deepEqual(w.sweep(), []);
  advance(1);
  const second = open();
  assert.equal(second.sweep()[0].opened, day);
  assert.equal(w.claim("op","first"), true);
  assert.equal(second.claim("op","second"), false);
  advance(29 * day);
  assert.equal(second.observe("op", 0, null), "hold");
  assert.equal(w.sweep()[0].owner, "first");
  assert.equal(w.sweep()[0].opened, day);
  assert.equal(w.reserve(order, input()), "retry");
  assert.equal(w.reserve(order, input("other")), "blocked");
  assert.equal(w.entries().length, 0);
  assert.equal(w.observe("op", 1, proof("succeeded")), "succeeded");
  assert.deepEqual(second.sweep(), []);
  assert.equal(w.entries().length, 1);
});

test("stale reads and repeated failures cannot duplicate or erase a reversal", t => {
  const { w, open } = setup(t);
  const other = open();
  assert.equal(w.observe("op", 0, proof("succeeded")), "succeeded");
  assert.equal(other.observe("op", 0, proof("pending")), "stale");
  assert.equal(w.observe("op", 1, proof("failed")), "failed");
  assert.equal(other.observe("op", 2, proof("failed")), "failed");
  assert.deepEqual(w.entries().map(e=>e.minor), ["300","-300"]);
  assert.equal(other.sweep()[0].reason,"failed");
  assert.equal(w.observe("op", 3, proof("succeeded")), "hold");
  assert.equal(other.jobs()[0].status,"failed");
  assert.equal(other.reserve(order,input("new")), "blocked");
  assert.equal(w.entries().length, 2);
});

test("partial amounts and independent refunds cannot share IDs or exceed the balance", t => {
  const { w } = setup(t);
  w.observe("op", 0, proof("succeeded"));
  assert.equal(w.reserve(order,input("over","701")), "blocked");
  const next = input("other");
  assert.equal(w.reserve(order, next), "reserved");
  assert.equal(w.observe("other",0,{...proof("succeeded",next), refundId:"r-op"}),"hold");
  assert.equal(w.observe("other",1,proof("succeeded",next)),"succeeded");
  assert.deepEqual(w.entries().map(x=>x.minor),["300","300"]);
  assert.equal(w.reserve(order,{...next,operationId:"duplicate"}),"conflict");
  assert.equal(w.reserve(order,input("last","400")), "reserved");
});

test("no credit for a failure without an earlier success or a mismatched identity", t => {
  const { w } = setup(t);
  const failed = proof("failed");
  const checks = ["refundId","failureId","reason","currency","operationId","transactionId","evidenceId",
    "orderId","adjustmentId","action","amountMinor"];
  for (const [version,k] of checks.entries())
    assert.equal(w.observe("op",version,{...failed,[k]:""}),"hold");
  assert.equal(w.observe("op",checks.length,failed),"failed");
  assert.equal(w.entries().length,0);
  assert.equal(w.sweep()[0].reason,"failed");
});

test("reversal and follow-up are atomic if SQLite cannot store the case", t => {
  const { w, open, file } = setup(t);
  w.observe("op",0,proof("succeeded"));
  const fault = new DatabaseSync(file);
  try {
    fault.exec("CREATE TRIGGER stop BEFORE INSERT ON rw_cases BEGIN SELECT RAISE(ABORT,'fault'); END");
    assert.throws(()=>w.observe("op",1,proof("failed")),/fault/);
    assert.equal(w.entries().length,1);
    assert.equal(w.jobs()[0].status,"succeeded");
    fault.exec("DROP TRIGGER stop");
  } finally { fault.close(); }
  assert.equal(open().observe("op",1,proof("failed")),"failed");
  assert.equal(w.entries().length,2);
  assert.equal(w.sweep().length,1);
});

test("requires_action, canceled and pending are never posted as successes", t => {
  const { w, advance } = setup(t);
  w.observe("op",0,proof("pending"));
  advance(day);
  assert.equal(w.sweep()[0].reason,"overdue");
  w.observe("op",1,proof("requires_action"));
  assert.equal(w.sweep()[0].reason,"requires_action");
  w.observe("op",2,proof("canceled"));
  assert.equal(w.sweep()[0].reason,"canceled");
  assert.equal(w.entries().length,0);
  assert.equal(w.reserve(order,input("other")),"blocked");
});

test("aborted refund write releases its lock and invalidates the cached check", t => {
  const dir = mkdtempSync(join(tmpdir(), "rw-abort-"));
  const file = join(dir, "watch.sqlite");
  const w = openSqliteRefundWatch(file);
  const db = new DatabaseSync(file);
  t.after(() => { w.close(); db.close(); rmSync(dir, {recursive:true, force:true}); });
  db.exec("CREATE TRIGGER abort_job BEFORE INSERT ON rw_jobs BEGIN SELECT RAISE(ABORT, 'abort first'); END");
  assert.throws(() => w.reserve(order, input()), /abort first/);
  assert.equal(db.prepare("SELECT count(*) AS n FROM rw_orders").get().n, 0);
  db.exec("DROP TRIGGER abort_job");
  assert.equal(w.reserve(order, input()), "reserved");
  assert.equal(w.jobs().length, 1);
  assert.equal(w.entries().length, 0);
});
