import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const sqlite = process.getBuiltinModule?.("node:sqlite");
const sqliteTest = sqlite ? test : test.skip;
const { openSqliteCaptureLedger: open } = sqlite ? await import("@minikwave/verification-core/sqlite") : {};
const base = { transactionId: "transaction", amountMinor: "200", currency: "USD" };
const proof = { operationId: "order", ...base, status: "not-processed", reference: "unpaid", attempt: 1 };
const denied = { code: "ERR_REVIEW_FORBIDDEN" };

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "session-approval-"));
  const file = join(dir, "ledger.sqlite");
  const roles = new Map([
    ["read", { operatorId: "r", role: "reviewer", sessionId: "reader-1" }],
    ["approve", { operatorId: "a", role: "approver", sessionId: "signer-1" }],
    ["other", { operatorId: "a", role: "approver", sessionId: "signer-2" }],
  ]);
  let now = 0;
  const options = {
    workMode: "external", reviewAfterMs: 1, clock: () => now,
    resolveOperator: token => roles.get(token),
    isSessionActive: actor => [...roles.values()].some(row => row.sessionId === actor.sessionId
      && row.operatorId === actor.operatorId && row.role === actor.role),
  };
  const connections = new Set();
  function connect(overrides) {
    const db = open(file, { ...options, ...overrides });
    connections.add(db);
    return db;
  }
  t.after(() => {
    for (const db of connections) db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const ledger = connect();
  ledger.claim({ operationId: "order", evidenceIds: ["proof"], binding: base, fingerprint: "fixed" });
  await ledger.runExternal("order", { idempotency: "operationId", execute: () => null, lookup: assert.fail });
  now++;
  const calls = { reads: 0, writes: 0 };
  const lookup = () => {
    calls.reads++;
    return calls.writes ? { ...proof, status: "completed", result: "ok" } : proof;
  };
  const preview = () => ledger.reconcileExternal("order", { credential: "read", attempt: 1, lookup });
  const input = { credential: "approve", reference: proof.reference, attempt: 1 };
  const approve = overrides => ledger.approveExternal("order", { ...input, ...overrides });
  const send = approvalId => ({
    credential: "approve", attempt: 1, lookup,
    redeliver: { reference: proof.reference, approvalId, executeOnce(id, attempt, guard) {
      guard();
      calls.writes++;
    } },
  });
  await preview();
  return { roles, calls, ledger, connect, preview, approve, send, advance: ms => { now += ms; } };
}

sqliteTest("approval binds both sessions, operation, attempt and provider reference before lookup", async t => {
  const { ledger, calls, approve, send } = await fixture(t);
  for (const patch of [{ credential: "read" }, { attempt: "1" }, { attempt: 2 }, { reference: "wrong" }]) {
    assert.throws(() => approve(patch), denied);
  }
  const request = send(approve().approvalId);
  for (const patch of [{ credential: "other" }, { attempt: 2 }, send(undefined), send("x".repeat(43)),
    { redeliver: { ...request.redeliver, reference: "changed" } }]) {
    await assert.rejects(ledger.reconcileExternal("order", { ...request, ...patch }), denied);
  }
  await assert.rejects(ledger.reconcileExternal("other", request), denied);
  assert.deepEqual(calls, { reads: 1, writes: 0 });
});

sqliteTest("an approval expires at two minutes, even if the user is still signed in", async t => {
  const { ledger, advance, approve, send, calls } = await fixture(t);
  const approval = approve();
  assert.equal(approval.expiresAtMs, 120001);
  advance(120000);
  await assert.rejects(ledger.reconcileExternal("order", send(approval.approvalId)), denied);
  assert.equal(calls.writes, 0);
  advance(179999);
  const last = approve();
  assert.equal(last.expiresAtMs, 300001);
  advance(1);
  assert.throws(approve, denied);
  await assert.rejects(ledger.reconcileExternal("order", send(last.approvalId)), denied);
});

sqliteTest("a replaced approval or preview stays invalid across connections", async t => {
  const { approve, send, preview, connect } = await fixture(t);
  const first = approve();
  const second = approve();
  const db = connect();
  await assert.rejects(db.reconcileExternal("order", send(first.approvalId)), denied);
  await preview();
  await assert.rejects(db.reconcileExternal("order", send(second.approvalId)), denied);
  assert.equal((await db.reconcileExternal("order", send(approve().approvalId))).decision, "completed");
});

sqliteTest("a second host cannot disable session checks on an upgraded file", async t => {
  const { connect, approve, send } = await fixture(t);
  const db = connect({ isSessionActive: undefined,
    resolveOperator: () => ({ operatorId: "a", role: "approver" }) });
  await assert.rejects(db.reconcileExternal("order", send(undefined)), denied);
  const untrusted = connect({ isSessionActive: async () => true });
  await assert.rejects(untrusted.reconcileExternal("order", send(approve().approvalId)), denied);
  const secretId = connect({ resolveOperator: () => ({ operatorId: "r", role: "reviewer", sessionId: "read" }),
    isSessionActive: () => true });
  assert.throws(() => secretId.overdueOperations("read"), denied);
});

sqliteTest("two redeliveries race for one approval, only one can send", async t => {
  const { ledger, connect, approve, send, calls } = await fixture(t);
  const second = connect();
  const request = send(approve().approvalId);
  const results = await Promise.all([ledger, second].map(db => db.reconcileExternal("order", request)));
  assert.deepEqual(results.map(row => row.decision).sort(), ["completed", "superseded"]);
  assert.equal(calls.writes, 1);
  await assert.rejects(second.reconcileExternal("order", request), denied);
});

sqliteTest("reviewer revocation during provider lookup leaves the original attempt intact", async t => {
  const { ledger, roles, approve, send, calls } = await fixture(t);
  const request = send(approve().approvalId);
  request.lookup = () => { roles.delete("read"); return proof; };
  await assert.rejects(ledger.reconcileExternal("order", request), denied);
  assert.equal(calls.writes, 0);
  roles.set("read-again", { operatorId: "r", role: "reviewer", sessionId: "reader-2" });
  assert.equal(ledger.reviewHistory("order", "read-again")?.length, 1);
});

sqliteTest("the adapter's final guard blocks revocation after reservation and before POST", async t => {
  const { ledger, roles, approve, send, calls } = await fixture(t);
  const request = send(approve().approvalId);
  const deliver = request.redeliver.executeOnce;
  request.redeliver.executeOnce = async (...args) => {
    roles.delete("approve");
    deliver(...args);
  };
  await assert.rejects(ledger.reconcileExternal("order", request), denied);
  assert.equal(calls.writes, 0);
  assert.deepEqual(ledger.pendingOperations(), ["order"]);
  assert.equal(ledger.reviewHistory("order", "read").at(-1).decision, "redeliver");
  await assert.rejects(ledger.reconcileExternal("order", { ...request, credential: "other" }), denied);
});

// Exercise the actual adapter with a local HTTP response fixture. This test
// must never contact Stripe, require a sandbox key or create an authorization.
sqliteTest("Stripe adapter rechecks both sessions after its final GET and before capture", async t => {
  const adapterPath = new URL("../examples/stripe-sandbox.mjs", import.meta.resolve("@minikwave/verification-core"));
  const { stripeSandbox } = await import(adapterPath);
  const { ledger, approve, send, roles } = await fixture(t);
  const scope = "0".repeat(32);
  const adapter = stripeSandbox({ key: ["sk", "test", "fixture"].join("_"), scope });
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, { method }) => {
    seen.push([method, url]);
    roles.delete("read");
    return Response.json({
      id: "pi_test", livemode: false, created: 100, metadata: { verification_core: scope },
      status: "requires_capture", capture_method: "manual", amount: 200, currency: "usd",
      amount_received: 0, amount_capturable: 200, latest_charge: {
        id: "ch_test", livemode: false, payment_intent: "pi_test", amount: 200, currency: "usd",
        amount_refunded: 0, disputed: false, paid: true, captured: false, amount_captured: 0,
        payment_method_details: { card: { capture_before: 10000 } },
      },
    }, { headers: { date: new Date(101000).toUTCString() } });
  });
  const request = send(approve().approvalId);
  request.redeliver.executeOnce = (id, attempt, guard) => adapter.executeOnce("pi_test", attempt, guard);
  await assert.rejects(ledger.reconcileExternal("order", request), denied);
  assert.deepEqual(seen, [["GET", "https://api.stripe.com/v1/payment_intents/pi_test?expand[]=latest_charge"]]);
  assert.deepEqual(ledger.pendingOperations(), ["order"]);
});
