import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decideCapture } from "@minikwave/verification-core";

const sqlite = process.getBuiltinModule?.("node:sqlite");
const sqliteTest = sqlite ? test : test.skip;
const localTest = sqlite?.DatabaseSync.prototype.setAuthorizer ? test : test.skip;
const { openSqliteCaptureLedger: open } = sqlite ? await import("@minikwave/verification-core/sqlite") : {};
const cli = fileURLToPath(new URL("../fixtures/review-client.mjs", import.meta.url));
const resolveOperator = token => ({
  read: { operatorId: "operator", role: "reviewer" },
  approve: { operatorId: "supervisor", role: "approver" },
})[token];
const deadline = () => ({ signal: AbortSignal.timeout(30000) });

function record(id, status = "completed", attempt = 1) {
  return {
    operationId: id, transactionId: "tx-" + id, amountMinor: "200", currency: "USD",
    status, attempt, reference: [id, status, attempt].join("-"),
    ...(status === "completed" && { result: { delivered: id } }),
    ...(status === "failed" && { code: "declined" }),
  };
}

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "core-review-"));
  const file = join(dir, "claims.sqlite");
  const connections = [];
  const children = [];
  let time = 1000;
  const connect = (mode = "external") => {
    const ledger = open(file, { workMode: mode, reviewAfterMs: 100, clock: () => time, resolveOperator });
    connections.push(ledger);
    return ledger;
  };
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const stopped = once(child, "exit");
        child.kill("SIGKILL");
        await stopped;
      }
    }
    for (const ledger of connections) ledger.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return { file, children, connect, advance(ms) { time += ms; } };
}

for (const policy of ["receipt-or-payment", "receipt-only"]) {
  sqliteTest(policy + " / reconcile the operator queue after forced stops", async t => {
    const { file, children } = setup(t);
    const orders = ["already", "unsent", "interrupted"];
    const effects = [];
    const posts = [];
    const confirmed = new Set();
    const applied = Promise.withResolvers();
    const bothReading = Promise.withResolvers();
    let waitForBoth = false, readers = 0;

    // Separate HTTP provider. The negative evidence comes from a separate
    // confirmation, never just the absence of a row. Count even duplicate POSTs.
    const provider = createServer(async (req, res) => {
      const id = req.url.slice(1);
      assert.equal(req.headers["idempotency-key"], id);
      const attempt = Number(req.headers["x-attempt"]);
      if (req.method === "POST") {
        posts.push([id, attempt]);
        if (!effects.includes(id)) effects.push(id);
        if (id === "interrupted" && attempt === 2) {
          applied.resolve();
          return; // Cut the recovering worker off after the external effect.
        }
      } else if (waitForBoth && id === "unsent" && attempt === 1) {
        if (++readers === 2) bothReading.resolve();
        await bothReading.promise;
        res.end(JSON.stringify(record(id, "not-processed", 1)));
        return;
      }
      const reply = effects.includes(id) ? record(id, "completed", attempt)
        : confirmed.has(id) ? record(id, "not-processed", attempt) : null;
      res.end(JSON.stringify(reply));
    });
    provider.listen(0, "127.0.0.1");
    await once(provider, "listening");
    t.after(() => { provider.close(); provider.closeAllConnections(); });
    const env = {
      ...process.env, TEST_OPERATOR: "operator-A",
      TEST_PROVIDER: "http://127.0.0.1:" + provider.address().port,
    };
    const killed = [];
    for (const id of orders) {
      const point = id === "already" ? "after-send" : "before-send";
      const child = fork(new URL("../fixtures/review-dispatch.mjs", import.meta.url),
        [file, policy, id, point], { env, stdio: ["ignore", "ignore", "inherit", "ipc"] });
      children.push(child);
      const [ready] = await once(child, "message", deadline());
      assert.deepEqual(ready, { id, point });
      const stopped = once(child, "exit", deadline());
      child.kill("SIGKILL");
      await stopped;
      killed.push(child.pid);
    }

    function launch(args, operator = env.TEST_OPERATOR) {
      const child = spawn(process.execPath, [cli, file, ...args], {
        env: { ...env, TEST_OPERATOR: operator }, stdio: ["ignore", "pipe", "inherit"],
      });
      children.push(child);
      let output = "";
      child.stdout.on("data", data => { output += data; });
      const done = once(child, "close", deadline()).then(([code]) => ({
        code, result: output ? JSON.parse(output) : null,
      }));
      return { child, done };
    }
    async function command(args, code = 0) {
      const response = await launch(args).done;
      assert.equal(response.code, code);
      return response.result;
    }
    const queue = await command(["list"]);
    assert.deepEqual(queue.map(row => row.operationId), [...orders].sort());
    assert.ok(queue.every(row => row.attempt === 1 && row.phase === "dispatched" && row.bound));
    assert.deepEqual(effects, ["already"]);
    assert.equal((await command(["check", "already", "1"])).decision, "completed");
    assert.equal((await command(["check", "unsent", "1"], 2)).decision, "unknown");
    assert.equal(posts.length, 1);
    assert.equal((await command(["list"])).length, 2);

    for (const id of ["unsent", "interrupted"]) {
      confirmed.add(id);
      const preview = await command(["check", id, "1"], 2);
      assert.equal(preview.decision, "not-processed");
      const args = ["redeliver", id, "1", preview.reference];
      if (id === "unsent") {
        waitForBoth = true;
        const results = await Promise.all([launch(args).done, launch(args, "operator-B").done]);
        assert.deepEqual(results.map(r => r.result.decision).sort(), ["completed", "superseded"]);
        assert.equal(readers, 2);
      } else {
        const worker = launch(args);
        await Promise.race([applied.promise, worker.done.then(() => assert.fail("Expected interrupted send"))]);
        worker.child.kill("SIGKILL");
        await worker.done;
        killed.push(worker.child.pid);
        const [row] = await command(["list"]);
        assert.equal(row.attempt, 2);
        assert.equal((await command(["check", id, "2"])).decision, "completed");
      }
      const history = await command(["history", id]);
      assert.equal(history.filter(entry => entry.decision === "redeliver").length, 1);
      assert.equal(history.filter(entry => entry.decision === "completed").length, 1);
    }
    const missing = orders.filter(id => !effects.includes(id));
    const duplicateRequests = posts.length - new Set(posts.map(([id]) => id)).size;
    assert.deepEqual(posts, [["already", 1], ["unsent", 2], ["interrupted", 2]]);
    assert.deepEqual(effects, orders);
    assert.deepEqual(missing, []);
    assert.equal(duplicateRequests, 0);
    assert.deepEqual(await command(["list"]), []);
    const after = open(file, { workMode: "external" });
    try {
      assert.deepEqual(after.pendingOperations(), []);
      for (const id of orders) assert.deepEqual(after.getOperation(id), { status: "completed", result: { delivered: id } });
    } finally {
      after.close();
    }
    t.diagnostic("killed=" + killed + " orders=" + orders.length + " POST=" + JSON.stringify(posts)
      + " effects=" + effects.length + " duplicatePOST=" + duplicateRequests + " missing=" + missing.length);
  });
}

function admit(ledger, id = "order", nowMs = 1000) {
  const { transactionId, amountMinor, currency } = record(id);
  const input = {
    expectedTransactionId: transactionId, expectedAmountMinor: amountMinor,
    receipt: { transactionId, amountMinor, currency, evidenceId: "receipt-" + id, issuedAtMs: 1000 },
  };
  return decideCapture(input, currency, "receipt-only", { ledger, operationId: id, nowMs, maxAgeMs: 500 });
}

const pending = { execute: () => null, lookup: () => null, idempotency: "operationId" };
const operator = { credential: "read", attempt: 1 };
const approver = { credential: "approve", attempt: 1 };
const negative = record("order", "not-processed");

localTest("age starts at admission or dispatch, survives restart and never resets on retry", async t => {
  const app = setup(t);
  const ledger = app.connect();
  const local = app.connect("local");
  assert.equal(admit(ledger).use, "first-use");
  assert.equal(admit(local, "local").use, "first-use");
  app.advance(99);
  assert.deepEqual(ledger.overdueOperations("read"), []);
  app.advance(1);
  assert.deepEqual(ledger.overdueOperations("read"), [{
    operationId: "order", mode: "external", phase: "ready", ageMs: 100,
    attempt: 0, bound: true, idempotent: false,
  }]);
  assert.equal(local.overdueOperations("read")[0].operationId, "local");
  await ledger.runExternal("order", pending);
  app.advance(99);
  await assert.rejects(ledger.reconcileExternal("order", { ...operator, lookup: assert.fail }), /overdue/);
  assert.deepEqual(ledger.overdueOperations("read"), []);
  app.advance(1);
  assert.equal(admit(ledger, "order", 1200).use, "retry");
  await ledger.runExternal("order", { execute: assert.fail, lookup: () => null });
  ledger.close();
  const next = app.connect();
  assert.equal(next.overdueOperations("read")[0].ageMs, 100);
  assert.equal(next.overdueOperations("read")[0].attempt, 1);
  assert.throws(() => open(app.file, { reviewAfterMs: 0 }), /positive/);
  const outcome = await next.reconcileExternal("order", { ...operator, lookup: () => record("order", "failed") });
  assert.deepEqual(outcome.state, { status: "failed", code: "declined" });
  assert.deepEqual(next.overdueOperations("read"), []);
  assert.deepEqual(next.pendingOperations(), []);
  assert.equal(admit(next).use, "retry");
});

sqliteTest("unknown, pending, wrong evidence and stale approvals never permit a send", async t => {
  const app = setup(t);
  const ledger = app.connect();
  admit(ledger);
  await ledger.runExternal("order", pending);
  app.advance(100);
  let sends = 0;
  const review = (lookup, reference = negative.reference) => ledger.reconcileExternal("order", {
    ...approver, lookup, redeliver: { reference, executeOnce: () => { sends++; } },
  });
  for (const [reply, decision] of [
    [null, "unknown"], [record("order", "pending"), "pending"], [negative, "review-required"],
    [{ ...negative, attempt: 2 }, "mismatch"], [{ ...negative, reference: "" }, "mismatch"],
    [{ ...negative, operationId: "other" }, "mismatch"],
    [{ ...record("order"), transactionId: "other" }, "mismatch"],
    [{ ...record("order"), amountMinor: "201" }, "mismatch"],
    [{ ...record("order"), currency: "EUR" }, "mismatch"],
  ]) {
    assert.equal((await review(() => reply)).decision, decision);
    assert.equal(ledger.getOperation("order").status, "processing");
  }
  assert.equal((await review(() => { throw new Error("outage"); })).decision, "lookup-error");
  await ledger.reconcileExternal("order", { ...operator, lookup: () => negative });
  assert.equal((await review(() => negative, "stale")).decision, "review-required");
  await ledger.reconcileExternal("order", { ...operator, lookup: () => negative });
  // The original operation finishes between preview and approval.
  assert.equal((await review(() => record("order"))).decision, "completed");
  assert.equal(sends, 0);
  assert.deepEqual(ledger.pendingOperations(), []);
});

sqliteTest("a provider without an original idempotency guarantee can only be reconciled", async t => {
  const app = setup(t);
  const ledger = app.connect();
  admit(ledger);
  await ledger.runExternal("order", { ...pending, idempotency: undefined });
  app.advance(100);
  const review = await ledger.reconcileExternal("order", {
    ...approver, lookup: () => negative, redeliver: { reference: negative.reference, executeOnce: assert.fail },
  });
  assert.equal(review.decision, "manual-review");
  assert.equal(ledger.overdueOperations("read").length, 1);
  assert.equal((await ledger.reconcileExternal("order", {
    ...operator, lookup: () => record("order"),
  })).decision, "completed");
});

sqliteTest("redelivery needs an atomic audit entry and a new attempt fences late replies", async t => {
  const app = setup(t);
  const ledger = app.connect();
  admit(ledger);
  const late = Promise.withResolvers();
  const first = ledger.runExternal("order", { ...pending, execute: () => late.promise });
  app.advance(100);
  let sends = 0;
  const retry = {
    ...approver, lookup: (_, n) => n === 1 ? negative : null,
    redeliver: { reference: negative.reference, executeOnce: () => { sends++; throw new Error("timeout"); } },
  };
  await ledger.reconcileExternal("order", { ...operator, lookup: () => negative });
  const admin = new sqlite.DatabaseSync(app.file);
  try {
    admin.exec(`CREATE TRIGGER halt BEFORE INSERT ON capture_reviews
      WHEN NEW.decision = 'redeliver' BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`);
    await assert.rejects(ledger.reconcileExternal("order", retry), /audit unavailable/);
    assert.equal(sends, 0);
    assert.equal(ledger.overdueOperations("read")[0].attempt, 1);
    admin.exec("DROP TRIGGER halt");
  } finally {
    admin.close();
  }
  assert.equal((await ledger.reconcileExternal("order", retry)).decision, "unknown");
  assert.equal(sends, 1);
  late.resolve(record("order", "failed"));
  assert.equal((await first).status, "processing");
  assert.deepEqual(ledger.reviewHistory("order", "read").map(row => row.decision),
    ["not-processed", "redeliver", "send-error", "unknown"]);
  assert.deepEqual(ledger.overdueOperations("read"), []);
  app.advance(100);
  assert.equal(ledger.overdueOperations("read")[0].attempt, 2);
  await assert.rejects(ledger.reconcileExternal("order", retry), /overdue/);
  const replay = { ...retry, attempt: 2, lookup: () => ({ ...negative, attempt: 2 }) };
  await ledger.reconcileExternal("order", { ...replay, credential: "read", redeliver: undefined });
  assert.equal((await ledger.reconcileExternal("order", replay)).decision, "review-required");
  assert.equal(sends, 1);
  assert.equal((await ledger.reconcileExternal("order", {
    ...operator, attempt: 2, lookup: () => record("order"),
  })).decision, "completed");
});

sqliteTest("a pre-upgrade dispatch of unknown age is visible, never retroactively idempotent", async t => {
  const app = setup(t);
  const ledger = app.connect();
  admit(ledger);
  await ledger.runExternal("order", pending);
  ledger.close();
  const old = new sqlite.DatabaseSync(app.file);
  try {
    old.exec(`
      DROP TABLE capture_reviews;
      DROP INDEX capture_work_age;
      ALTER TABLE capture_work DROP COLUMN since_ms;
      ALTER TABLE capture_work DROP COLUMN binding_sha256;
      ALTER TABLE capture_work DROP COLUMN attempt;
      ALTER TABLE capture_work DROP COLUMN idempotent;
    `);
  } finally {
    old.close();
  }
  const next = app.connect();
  assert.deepEqual(next.overdueOperations("read"), [{
    operationId: "order", ageMs: null, phase: "dispatched", attempt: 1, mode: "external",
    bound: false, idempotent: false,
  }]);
  await assert.rejects(next.reconcileExternal("order", { ...operator, lookup: assert.fail }), /bound/);
  assert.equal(admit(next, "order", 1501).use, "rejected");
  assert.equal(next.overdueOperations("read")[0].bound, false);
  assert.equal(admit(next).use, "retry");
  assert.equal(next.overdueOperations("read")[0].bound, true);
  const response = await next.reconcileExternal("order", { ...operator, lookup: () => negative });
  assert.equal(response.decision, "manual-review");
});

sqliteTest("a delayed original and a recovery use the same provider key even if their sends cross", async t => {
  const app = setup(t);
  const ledger = app.connect();
  admit(ledger);
  const provider = new sqlite.DatabaseSync(join(dirname(app.file), "provider.sqlite"));
  try {
    provider.exec("CREATE TABLE delivered (provider_key TEXT PRIMARY KEY)");
    const requests = [];
    function deliver(key) {
      requests.push(key);
      provider.prepare("INSERT INTO delivered VALUES (?) ON CONFLICT DO NOTHING").run(key);
      return record(key);
    }
    const release = Promise.withResolvers();
    const original = ledger.runExternal("order", {
      ...pending, execute: async id => { await release.promise; return deliver(id); },
    });
    app.advance(100);
    const lookup = (id, n) => provider.prepare("SELECT 1 FROM delivered WHERE provider_key = ?").get(id)
      ? record(id, "completed", n) : negative;
    await ledger.reconcileExternal("order", { ...operator, lookup });
    const recovered = await ledger.reconcileExternal("order", {
      ...approver, lookup,
      redeliver: {
        reference: negative.reference,
        async executeOnce(id) {
          release.resolve();
          assert.equal((await original).status, "processing");
          deliver(id);
        },
      },
    });
    assert.equal(recovered.state.status, "completed");
    assert.deepEqual(requests, ["order", "order"]);
    const external = provider.prepare("SELECT provider_key FROM delivered").all().map(row => row.provider_key);
    assert.deepEqual(external, ["order"]);
    t.diagnostic("delayed original and recovery: sends=" + requests.length + " provider effects=" + external.length);
  } finally {
    provider.close();
  }
});

sqliteTest("an unbound claim cannot opt into recoverable dispatch", async t => {
  const ledger = setup(t).connect();
  ledger.claim({ operationId: "unbound", fingerprint: "opaque", evidenceIds: ["proof"] });
  await assert.rejects(ledger.runExternal("unbound", { ...pending, execute: assert.fail }), /verified capture/);
  assert.equal(ledger.getOperation("unbound").phase, "ready");
});
