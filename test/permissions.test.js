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
  const dir = mkdtempSync(join(tmpdir(), "operator-access-"));
  const file = join(dir, "claims.sqlite");
  const roles = new Map([
    ["read-credential", { operatorId: "alice", role: "reviewer" }],
    ["approve-credential", { operatorId: "bob", role: "approver" }],
  ]);
  let clock = 0;
  const options = { workMode: "external", reviewAfterMs: 1, clock: () => clock };
  const ledger = open(file, { ...options, resolveOperator: token => roles.get(token) });
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); });
  ledger.claim({ operationId: "order", evidenceIds: ["e1"], binding: base, fingerprint: "fixed" });
  await ledger.runExternal("order", { idempotency: "operationId", execute: () => null, lookup: assert.fail });
  clock++;
  const calls = { reads: 0, sends: 0 };
  const lookup = () => { calls.reads++; return proof; };
  const check = { credential: "read-credential", attempt: 1, lookup };
  const approval = {
    credential: "approve-credential", attempt: 1, lookup,
    redeliver: { reference: proof.reference, executeOnce: () => { calls.sends++; } },
  };
  return { ledger, calls, roles, check, approval, file, options };
}

sqliteTest("deny by default and never accept a caller-supplied identity or role", async t => {
  const { ledger, calls, file, options, check, approval } = await fixture(t);
  const unconfigured = open(file, options);
  try {
    await assert.rejects(unconfigured.reconcileExternal("order", approval), denied);
    assert.throws(() => unconfigured.overdueOperations(check.credential), denied);
  } finally { unconfigured.close(); }
  for (const credential of [check.credential, undefined, "", "unknown"]) {
    await assert.rejects(ledger.reconcileExternal("order", {
      ...approval, credential, operatorId: "bob", role: "approver",
    }), denied);
  }
  await assert.rejects(ledger.reconcileExternal("order", { ...check, credential: approval.credential }), denied);
  assert.throws(() => ledger.overdueOperations(approval.credential), denied);
  assert.throws(() => ledger.reviewHistory("order", approval.credential), denied);
  assert.deepEqual(calls, { reads: 0, sends: 0 });
  assert.deepEqual(ledger.reviewHistory("order", check.credential), []);
  assert.equal(ledger.overdueOperations(check.credential)[0].attempt, 1);
});

sqliteTest("role revocation during provider lookup cancels the approval before reservation", async t => {
  const { ledger, calls, check, approval, roles } = await fixture(t);
  await ledger.reconcileExternal("order", check);
  await assert.rejects(ledger.reconcileExternal("order", {
    ...approval, async lookup() { roles.delete(approval.credential); return proof; },
  }), denied);
  assert.equal(calls.sends, 0);
  assert.equal(ledger.overdueOperations(check.credential)[0].attempt, 1);
  const history = ledger.reviewHistory("order", check.credential);
  assert.deepEqual(history.map(row => [row.role, row.operatorId]), [["reviewer", "alice"]]);
  assert.equal(JSON.stringify(history).includes("credential"), false);
});

sqliteTest("one identity cannot approve its own preview even through a second credential", async t => {
  const { ledger, calls, check, approval, roles } = await fixture(t);
  await ledger.reconcileExternal("order", check);
  roles.set(approval.credential, { operatorId: "alice", role: "approver" });
  assert.equal((await ledger.reconcileExternal("order", approval)).decision, "review-required");
  assert.equal(calls.sends, 0);
  assert.equal(ledger.overdueOperations(check.credential)[0].attempt, 1);
});

sqliteTest("a pre-upgrade review cannot authorize a new redelivery", async t => {
  const { ledger, calls, check, approval, roles, file, options } = await fixture(t);
  await ledger.reconcileExternal("order", check);
  ledger.close();
  const old = new sqlite.DatabaseSync(file);
  try { old.exec("ALTER TABLE capture_reviews DROP COLUMN verified_role"); } finally { old.close(); }
  const next = open(file, { ...options, resolveOperator: key => roles.get(key) });
  try {
    assert.equal(next.reviewHistory("order", check.credential)[0].role, null);
    assert.equal((await next.reconcileExternal("order", approval)).decision, "review-required");
    assert.equal(calls.sends, 0);
    await next.reconcileExternal("order", check);
    await next.reconcileExternal("order", { ...approval,
      lookup: (id, attempt) => attempt === 1 ? proof : { ...proof, status: "completed", result: true },
    });
    assert.equal(calls.sends, 1);
    assert.equal(next.getOperation("order").status, "completed");
  } finally { next.close(); }
});

test("the sandbox adapter rejects live keys and non-sandbox configuration before network access", async () => {
  const path = new URL("../examples/stripe-sandbox.mjs", import.meta.resolve("@minikwave/verification-core"));
  const { stripeSandbox } = await import(path);
  for (const key of ["sk_live_invalid", "other", "", undefined]) {
    assert.throws(() => stripeSandbox({ key, scope: "a".repeat(32) }), /sandbox key/);
  }
});
