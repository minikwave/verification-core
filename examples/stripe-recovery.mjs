// Opt-in integration test. Never reads live-mode keys or takes a real card.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqliteCaptureLedger } from "@minikwave/verification-core/sqlite";
import { startReviewHost } from "./review-host.mjs";
import { stripeSandbox } from "./stripe-sandbox.mjs";

const scope = process.env.VC_STRIPE_SCOPE || randomBytes(16).toString("hex");
const requests = [];
const provider = stripeSandbox({
  scope, key: process.env.STRIPE_SANDBOX_KEY,
  onRequest: request => requests.push(request),
});

if (process.send && process.argv[2] === "--worker") {
  const [, , , file, id, point] = process.argv;
  // Only the local queue clock is advanced. Provider timestamps are real.
  const ledger = openSqliteCaptureLedger(file, {
    workMode: "external", clock: () => Date.now() - 20 * 60 * 1000,
  });
  assert.equal(await provider.admit(ledger, id), "first-use");
  await ledger.runExternal(id, {
    idempotency: "operationId",
    async execute(key) {
      if (point === "after-capture") await provider.executeOnce(key);
      process.send({ point, requests });
      await new Promise(resolve => process.once("message", resolve));
    },
    lookup: assert.fail,
  });
} else {
  const dir = mkdtempSync(join(tmpdir(), "stripe-review-"));
  const file = join(dir, "work.sqlite");
  const reader = randomBytes(32).toString("hex");
  const approver = randomBytes(32).toString("hex");
  const roles = new Map([
    [reader, { operatorId: "observer", role: "reviewer" }],
    [approver, { operatorId: "supervisor", role: "approver" }],
  ]);
  const resolveOperator = token => roles.get(token);
  const stops = [];
  async function interrupt(id, point) {
    const child = fork(new URL(import.meta.url), ["--worker", file, id, point], {
      env: { ...process.env, VC_STRIPE_SCOPE: scope },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    const exit = once(child, "exit");
    try {
      const [message] = await Promise.race([
        once(child, "message", { signal: AbortSignal.timeout(60000) }),
        exit.then(() => { throw new Error("Worker exited before checkpoint"); }),
      ]);
      assert.equal(message.point, point);
      requests.push(...message.requests);
      stops.push({ pid: child.pid, point });
    } finally {
      child.kill("SIGKILL");
      await exit;
    }
  }

  let host;
  async function request(token, body) {
    const res = await fetch("http://127.0.0.1:" + host.port + "/review", {
      method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(90000),
    });
    return { status: res.status, reply: await res.json() };
  }
  try {
    const interrupted = await provider.authorize("interrupted");
    const delivered = await provider.authorize("delivered");
    assert.notEqual(interrupted, delivered);
    await interrupt(interrupted, "before-capture");
    await interrupt(delivered, "after-capture");
    const before = [await provider.audit(interrupted), await provider.audit(delivered)];
    assert.deepEqual(before.map(x => x.capturedCount), [0, 1]);
    host = await startReviewHost({ file, provider, resolveOperator });
    const list = await request(reader, { command: "list" });
    assert.equal(list.reply.length, 2);
    const check = { command: "check", id: interrupted, attempt: 1 };
    const preview = await request(reader, check);
    assert.equal(preview.reply.decision, "not-processed");
    const approval = { ...check, command: "redeliver", reference: preview.reply.reference };
    const count = requests.length;
    const denied = {
      readerSend: (await request(reader, approval)).status,
      invalidToken: (await request(randomBytes(32).toString("hex"), approval)).status,
      approverCheck: (await request(approver, check)).status,
      forgedRole: (await request(reader, { ...approval, role: "approver" })).status,
    };
    assert.deepEqual(Object.values(denied), [403, 403, 403, 400]);
    assert.equal(requests.length, count);
    const afterDenials = await provider.audit(interrupted);
    assert.equal(afterDenials.capturedCount, 0);
    const already = await request(reader, { ...check, id: delivered });
    assert.equal(already.reply.decision, "completed");
    const race = await Promise.all([request(approver, approval), request(approver, approval)]);
    assert.equal(race.filter(r => r.reply.decision === "completed").length, 1);
    assert.ok(race.some(r => r.reply.decision === "superseded" || r.status === 409));
    const replay = await request(approver, approval);
    assert.equal(replay.status, 409);
    const history = (await request(reader, { command: "history", id: interrupted })).reply;
    assert.equal(history.filter(e => e.decision === "redeliver").length, 1);
    assert.equal(history.find(e => e.decision === "redeliver").operatorId, "supervisor");
    assert.equal(history.find(e => e.decision === "not-processed").operatorId, "observer");
    assert.deepEqual((await request(reader, { command: "list" })).reply, []);
    await host.close();
    host = undefined;

    const ledger = openSqliteCaptureLedger(file, { workMode: "external" });
    const after = [];
    try {
      assert.deepEqual(ledger.pendingOperations(), []);
      for (const id of [interrupted, delivered]) {
        const result = await provider.audit(id);
        assert.equal(result.captured, true);
        assert.equal(result.chargeCount, 1);
        assert.equal(result.capturedCount, 1);
        assert.equal(result.totalCaptured, 200);
        assert.equal(result.amountReceived, 200);
        assert.deepEqual(ledger.getOperation(id), { status: "completed", result: { charge: result.transactionId } });
        assert.equal(requests.filter(r => r.endpoint === "/payment_intents/" + id + "/capture").length, 1);
        after.push(result);
      }
      assert.equal(new Set(after.map(row => row.transactionId)).size, 2);
    } finally {
      ledger.close();
    }
    console.log(JSON.stringify({
      provider: "Stripe sandbox", stops, before, denied, providerCallsForDeniedRequests: 0,
      afterDenials, race: race.map(r => r.reply.decision || r.status), replay: replay.status, history, after,
      totalMinor: after.reduce((sum, row) => sum + row.totalCaptured, 0), currency: "USD",
      duplicates: 0, missing: 0, requests,
    }, null, 2));
  } finally {
    await host?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
