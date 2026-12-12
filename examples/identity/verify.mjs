import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { openSqliteCaptureLedger } from "../../src/sqlite.js";
import { startReviewHost } from "../review-host.mjs";
import { stripeSandbox } from "../stripe-sandbox.mjs";
import { openDirectory, signIn as login } from "./directory.mjs";

// Respect the identity provider's rate limit during repeated test logins.
async function signIn(url, account) {
  try { return await login(url, account); }
  catch (error) {
    if (error.message !== "Login denied (429)") throw error;
    await delay(11500);
    return login(url, account);
  }
}

if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== "--stripe")) {
  throw new Error("Expected no arguments or --stripe");
}
const stripeTest = process.argv[2] === "--stripe";
const dir = mkdtempSync(join(tmpdir(), "vc-sessions-"));
const file = join(dir, "jobs.sqlite");
const config = { file: join(dir, "auth.sqlite"), secret: randomBytes(32).toString("hex") };
const credentials = role => ({
  name: role, email: role + "@example.com", password: randomBytes(24).toString("hex"), role,
});
const reader = credentials("reviewer");
const signer = credentials("approver");
const requests = [];
const cases = [];
const scenarios = ["role-restored", "expired", "revoked", "reviewer-logout", "revoked-during-lookup"];
function synthetic() {
  const counts = new Map();
  const proof = operationId => ({ operationId, transactionId: "tx-" + operationId, currency: "USD", amountMinor: "200" });
  return {
    authorize: id => id,
    admit: (ledger, id) => ledger.claim({ operationId: id, binding: proof(id), fingerprint: id, evidenceIds: [id] }),
    lookup(id, attempt) {
      requests.push({ method: "GET", endpoint: id });
      const binding = { ...proof(id), reference: "tx-" + id };
      return counts.has(id) ? { ...binding, status: "completed", result: { charge: binding.transactionId } }
        : { ...binding, status: "not-processed", attempt };
    },
    async executeOnce(id, attempt, guard) {
      guard();
      requests.push({ method: "POST", endpoint: id + "/capture" });
      counts.set(id, (counts.get(id) ?? 0) + 1);
    },
    audit(id) {
      const n = counts.get(id) ?? 0;
      return { ...proof(id), capturedCount: n, totalCaptured: n * 200, amountReceived: n * 200 };
    },
  };
}
const provider = stripeTest ? stripeSandbox({
  key: process.env.STRIPE_SANDBOX_KEY,
  scope: process.env.VC_STRIPE_SCOPE || randomBytes(16).toString("hex"),
  onRequest: r => requests.push(r),
}) : synthetic();
const captures = () => requests.filter(r => r.method === "POST" && r.endpoint.endsWith("/capture")).length;
let directory, short, host, duringLookup;
async function start() {
  return startReviewHost({
    file, resolveOperator: directory.resolveOperator, isSessionActive: directory.isSessionActive,
    provider: {
      executeOnce: provider.executeOnce,
      async lookup(...args) {
        const evidence = await provider.lookup(...args);
        // Revoke after the provider answered but before the reservation commits.
        if (duringLookup) {
          const hook = duringLookup;
          duringLookup = undefined;
          hook();
        }
        return evidence;
      },
    },
  });
}
async function command(session, body, expected = 200) {
  const res = await fetch("http://127.0.0.1:" + host.port + "/review", {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + session.token },
    body: JSON.stringify(body), signal: AbortSignal.timeout(90000),
  });
  const result = await res.json();
  assert.equal(res.status, expected, body.command + " HTTP " + res.status + ", expected " + expected);
  return result;
}
try {
  directory = await openDirectory(config);
  short = await openDirectory({ ...config, expiresIn: 4 });
  await directory.provision(reader);
  const signerId = await directory.provision(signer);
  await assert.rejects(signIn(directory.baseURL, { ...reader, password: "incorrect-test-value" }), /401/);
  let reviewer = await signIn(directory.baseURL, reader);
  let approver = await signIn(directory.baseURL, signer);
  host = await start();
  for (const scenario of scenarios) {
    const id = await provider.authorize(scenario);
    // Reserve a real authorization and simulate interruption before sending.
    // Only work age is simulated. Identity and approval checks use wall time.
    const jobs = openSqliteCaptureLedger(file, { workMode: "external", clock: () => Date.now() - 1200000 });
    try {
      assert.equal(await provider.admit(jobs, id), "first-use");
      await assert.rejects(jobs.runExternal(id, {
        execute() { throw new Error("interrupted"); }, lookup: assert.fail, idempotency: "operationId",
      }), /interrupted/);
    } finally { jobs.close(); }
    const check = { command: "check", id, attempt: 1 };
    const preview = await command(reviewer, check);
    assert.equal(preview.decision, "not-processed");
    const approve = { ...check, command: "approve", reference: preview.reference };
    await command(reviewer, approve, 403);
    if (scenario === "expired") approver = await signIn(short.baseURL, signer);
    const grant = await command(approver, approve);
    assert.ok(grant.approvalId);
    const stale = { ...approve, command: "redeliver", approvalId: grant.approvalId };
    const priorPosts = captures();
    const priorRequests = requests.length;
    const revoke = () => assert.ok(directory.revoke(approver.sessionId));
    if (scenario === "role-restored") {
      directory.setRole(signerId, "reviewer");
      await command(approver, stale, 403);
      directory.setRole(signerId, "approver");
      await host.close();
      host = await start();
    } else if (scenario === "expired") {
      assert.ok(approver.expiresAt - Date.now() <= 4000);
      await delay(Math.max(0, approver.expiresAt - Date.now()) + 100);
      assert.ok(Date.now() >= approver.expiresAt);
      assert.ok(Date.now() < grant.expiresAtMs);
    } else if (scenario === "revoked") {
      revoke();
    } else if (scenario === "reviewer-logout") {
      await reviewer.signOut();
    } else {
      duringLookup = revoke;
    }
    await command(approver, stale, 403);
    await command(approver, approve, 403);
    assert.equal(duringLookup, undefined);
    const providerLookups = requests.length - priorRequests;
    assert.equal(providerLookups, scenario === "revoked-during-lookup" ? 1 : 0);
    if (scenario === "reviewer-logout") reviewer = await signIn(directory.baseURL, reader);
    else approver = await signIn(directory.baseURL, signer);
    await command(approver, stale, 403);
    assert.equal(requests.length - priorRequests, providerLookups);
    assert.equal(captures(), priorPosts);
    const before = await provider.audit(id);
    assert.equal(before.capturedCount, 0);
    assert.equal(before.amountReceived, 0);
    const list = await command(reviewer, { command: "list" });
    assert.equal(list.find(row => row.operationId === id)?.attempt, 1);
    assert.equal((await command(reviewer, check)).decision, "not-processed");
    const renewed = await command(approver, approve);
    assert.notEqual(renewed.approvalId, grant.approvalId);
    const send = { ...stale, approvalId: renewed.approvalId };
    await command(approver, stale, 403);
    const result = await command(approver, send);
    assert.equal(result.decision, "completed");
    await command(approver, send, 403);
    assert.equal(captures() - priorPosts, 1);
    const after = await provider.audit(id);
    assert.equal(after.capturedCount, 1);
    assert.equal(after.totalCaptured, 200);
    assert.equal(after.amountReceived, 200);
    assert.equal(result.state.result.charge, after.transactionId);
    const history = await command(reviewer, { command: "history", id });
    assert.equal(history.filter(r => r.decision === "redeliver").length, 1);
    cases.push({ scenario, stale: 403, staleReapproval: 403, retryWithNewSession: 403, providerLookups,
      deniedCaptures: 0, before, recovery: result.decision, after, usedApprovalReplay: 403 });
    console.error(scenario + " rejected stale approval, confirmed one capture");
  }
  assert.deepEqual(await command(reviewer, { command: "list" }), []);
  const db = openSqliteCaptureLedger(file, { workMode: "external" });
  try {
    assert.deepEqual(db.pendingOperations(), []);
    for (const row of cases) assert.equal(db.getOperation(row.after.operationId).status, "completed");
  } finally { db.close(); }
  assert.equal(new Set(cases.map(row => row.after.transactionId)).size, scenarios.length);
  console.log(JSON.stringify({
    provider: stripeTest ? "Stripe sandbox" : "synthetic", identity: "Better Auth", wrongPassword: 401,
    cases, captures: captures(), totalMinor: cases.reduce((n, c) => n + c.after.totalCaptured, 0),
    duplicates: captures() - cases.length, missing: scenarios.length - cases.length, requests,
  }, null, 2));
} finally {
  await host?.close();
  await short?.close();
  await directory?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
