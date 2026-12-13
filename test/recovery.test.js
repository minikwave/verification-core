import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const sqlite = process.getBuiltinModule?.("node:sqlite");
const sqliteTest = sqlite ? test : test.skip;
const localTest = sqlite?.DatabaseSync.prototype.setAuthorizer ? test : test.skip;
const { openSqliteCaptureLedger: open } = sqlite ? await import("@minikwave/verification-core/sqlite") : {};
const id = "order-1";
const completed = { status: "completed", result: { order: id } };
const failed = { status: "failed", code: "workFailed" };
const ready = { status: "processing", mode: "local", phase: "ready" };
const dispatched = { status: "processing", mode: "external", phase: "dispatched" };
const receive = async child => (await once(child, "message", { signal: AbortSignal.timeout(30000) }))[0];

async function kill(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "verification-core-recovery-"));
  const file = join(dir, "claims.sqlite");
  const children = [];
  const connections = [];
  // No unique constraints on business effects. A second commit is observable.
  const db = new sqlite.DatabaseSync(file);
  db.exec("CREATE TABLE effects (operation_id TEXT, step TEXT)");
  t.after(async () => {
    await Promise.all(children.map(kill));
    for (const ledger of connections) ledger.close();
    db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return {
    file, db,
    connect(workMode = "local") {
      const ledger = open(file, { workMode });
      connections.push(ledger);
      return ledger;
    },
    state() {
      const ledger = open(file);
      try { return ledger.getOperation(id); } finally { ledger.close(); }
    },
    attempts() {
      const log = file + ".attempts";
      return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0;
    },
    effects() {
      return db.prepare("SELECT step FROM effects WHERE operation_id = ? ORDER BY rowid").all(id).map(r => r.step);
    },
    async start(policy, mode, point, pending, provider = "", count = 1) {
      const batch = Array.from({ length: count }, () => fork(
        new URL("../fixtures/recovery-server.mjs", import.meta.url), [file, policy, mode, point, provider],
        { stdio: ["ignore", "ignore", "inherit", "ipc"] },
      ));
      children.push(...batch);
      for (const scan of await Promise.all(batch.map(receive))) assert.deepEqual(scan.pending, pending);
      return Promise.all(batch.map(async child => {
        const listening = receive(child);
        child.send("start");
        const { port } = await listening;
        const post = () => fetch("http://127.0.0.1:" + port, {
          method: "POST", signal: AbortSignal.timeout(30000),
        }).then(response => response.json());
        return { child, post };
      }));
    },
  };
}

async function interrupt(server, point, checkpoint = receive(server.child)) {
  const response = server.post().then(() => "unexpected reply", () => "disconnected");
  assert.deepEqual(await checkpoint, { stage: point });
  await kill(server.child);
  assert.equal(await response, "disconnected");
}

for (const policy of ["receipt-or-payment", "receipt-only"]) {
  for (const point of ["admitted", "local-midway", "local-committed", "failed"]) {
    localTest(policy + " / hard stop at " + point, async t => {
      const app = fixture(t);
      const [first] = await app.start(policy, "local", point, []);
      await interrupt(first, point);
      const expected = point === "failed" ? failed : completed;
      const terminal = point === "failed" || point === "local-committed";
      const before = app.effects();
      assert.deepEqual(app.state(), terminal ? expected : ready);
      assert.deepEqual(before, point === "local-committed" ? ["fulfill", "audit"] : []);
      assert.equal(app.attempts(), point === "admitted" ? 0 : 1);

      // Both processes scan before either can resume. Recovery runs at startup,
      // before the first HTTP retry arrives.
      const servers = await app.start(policy, "local", "restart", terminal ? [] : [id], "", 2);
      assert.deepEqual(app.state(), expected);
      const replies = await Promise.all(servers.map(s => s.post()));
      for (const reply of replies) assert.deepEqual(reply, { use: "retry", outcome: expected });
      assert.deepEqual(app.effects(), point === "failed" ? [] : ["fulfill", "audit"]);
      assert.equal(app.attempts(), point === "local-midway" ? 2 : 1);
      assert.equal(app.db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
      t.diagnostic("killed=" + first.child.pid + " restarted=" + servers.map(s => s.child.pid)
        + " attempts=" + app.attempts() + " rows=" + before.length + "->" + app.effects().length
        + " outcome=" + expected.status);
    });
  }

  for (const point of ["external-before-send", "external-in-flight", "external-committed"]) {
    sqliteTest(policy + " / hard stop at " + point, async t => {
      const app = fixture(t);
      // An independent HTTP service survives the application crash. Count
      // every request and append every effect, without provider deduplication.
      const effects = [];
      let posts = 0, reads = 0;
      const accepted = Promise.withResolvers();
      function commit() { effects.push({ operationId: id, ...completed }); }
      const provider = createServer((req, res) => {
        assert.equal(req.url, "/" + id);
        if (req.method === "POST") {
          posts++;
          if (point === "external-in-flight") {
            accepted.resolve({ stage: point });
            return; // The test finishes the accepted job after the crash.
          }
          commit();
        } else {
          reads++;
        }
        res.end(JSON.stringify(effects[0] ?? null));
      });
      provider.listen(0, "127.0.0.1");
      await once(provider, "listening");
      t.after(() => { provider.close(); provider.closeAllConnections(); });
      const url = "http://127.0.0.1:" + provider.address().port;
      const [first] = await app.start(policy, "external", point, [], url);
      const unsent = point === "external-before-send";
      const inFlight = point === "external-in-flight";
      await interrupt(first, point, inFlight ? Promise.race([accepted.promise,
        once(AbortSignal.timeout(30000), "abort")]) : undefined);
      assert.deepEqual(app.state(), dispatched);
      assert.equal(effects.length, inFlight || unsent ? 0 : 1);

      const [next] = await app.start(policy, "external", "restart", [id], url);
      if (unsent) {
        assert.deepEqual(await next.post(), { use: "retry", outcome: dispatched });
        assert.deepEqual(app.state(), dispatched);
        assert.equal(posts, 0);
        assert.equal(reads, 2);
        assert.equal(effects.length, 0);
        t.diagnostic("killed=" + first.child.pid + " restarted=" + next.child.pid
          + " POST=0 GET=2 effects=0 outcome=processing (reconciliation required)");
        return;
      }
      if (inFlight) {
        assert.deepEqual(app.state(), dispatched);
        assert.deepEqual(await next.post(), { use: "retry", outcome: dispatched });
        commit();
      }
      assert.deepEqual(await next.post(), { use: "retry", outcome: completed });
      assert.deepEqual(app.state(), completed);
      assert.deepEqual(await next.post(), { use: "retry", outcome: completed });
      assert.equal(posts, 1);
      assert.equal(reads, inFlight ? 3 : 1);
      assert.equal(effects.length, 1);
      t.diagnostic("killed=" + first.child.pid + " restarted=" + next.child.pid
        + " POST=" + posts + " GET=" + reads + " effects=" + effects.length + " outcome=completed");
    });
  }
}

const claim = { operationId: id, evidenceIds: ["proof"], fingerprint: "request" };

localTest("v1 and untracked claims remain owned and cannot be auto-executed", t => {
  const app = fixture(t);
  const old = open(app.file);
  old.claim(claim);
  old.close();
  app.db.exec("DROP TABLE capture_work"); // reproduce the original two-table ledger
  const local = app.connect();
  assert.deepEqual(local.getOperation(id), { status: "untracked" });
  assert.equal(local.claim(claim), "retry");
  assert.equal(local.claim({ ...claim, operationId: "another" }), "duplicateEvidence");
  assert.equal(local.claim({ ...claim, fingerprint: "changed" }), "retryConflict");
  assert.deepEqual(local.pendingOperations(), []);
  assert.equal(local.getOperation("unknown"), null);
  for (const key of [id, "unknown"]) {
    assert.throws(() => local.runLocal(key, assert.fail), /No matching/);
  }
});

localTest("admission and status commit together, including on storage failure", t => {
  const app = fixture(t);
  const ledger = app.connect();
  app.db.exec(`CREATE TRIGGER halt BEFORE INSERT ON capture_work
    BEGIN SELECT RAISE(ABORT, 'cannot save work'); END`);
  assert.throws(() => ledger.claim(claim), /cannot save work/);
  assert.equal(ledger.getOperation(id), null);
  assert.equal(app.db.prepare("SELECT count(*) n FROM capture_evidence").get().n, 0);
  app.db.exec("DROP TRIGGER halt");
  assert.equal(ledger.claim(claim), "first-use");
  assert.deepEqual(ledger.pendingOperations(), [id]);
  app.db.exec(`CREATE TRIGGER halt BEFORE UPDATE ON capture_work
    BEGIN SELECT RAISE(IGNORE); END`);
  const apply = () => ledger.runLocal(id, ({ run }) => {
    run("INSERT INTO effects VALUES (?, 'fulfill')", id);
    return null;
  });
  assert.throws(apply, /transition/);
  assert.deepEqual(app.effects(), []);
  assert.deepEqual(ledger.getOperation(id), ready);
  app.db.exec("DROP TRIGGER halt");
  assert.deepEqual(apply(), { status: "completed", result: null });
  assert.deepEqual(app.effects(), ["fulfill"]);
});

localTest("local work cannot commit early, modify the ledger or retain write access", async t => {
  const app = fixture(t);
  const ledger = app.connect();
  ledger.claim(claim);
  for (const statement of ["COMMIT", "DELETE FROM capture_work", "DROP TABLE effects"]) {
    assert.throws(() => ledger.runLocal(id, ({ run }) => {
      run("INSERT INTO effects VALUES (?, 'partial')", id);
      run(statement);
      return true;
    }), /authorized|prohibited/);
    assert.deepEqual(ledger.getOperation(id), ready);
    assert.deepEqual(app.effects(), []);
  }
  let late;
  assert.deepEqual(ledger.runLocal(id, async ({ run }) => {
    late = run;
    run("INSERT INTO effects VALUES (?, 'partial')", id);
  }), failed);
  await Promise.resolve();
  assert.throws(() => late("INSERT INTO effects VALUES (?, 'late')", id), /ended/);
  assert.deepEqual(app.effects(), []);
  assert.deepEqual(ledger.runLocal(id, assert.fail), failed);
});

localTest("storage rollback inside a caught SQL error cannot leak a subsequent write", t => {
  const app = fixture(t);
  const ledger = app.connect();
  ledger.claim(claim);
  app.db.exec("CREATE TABLE guard (v TEXT UNIQUE)");
  assert.throws(() => ledger.runLocal(id, ({ run }) => {
    run("INSERT INTO guard VALUES ('a')");
    assert.throws(() => run("INSERT OR ROLLBACK INTO guard VALUES ('a')"));
    assert.throws(() => run("INSERT INTO effects VALUES (?, 'late')", id));
    return true;
  }), /rolled back/);
  assert.deepEqual(ledger.getOperation(id), ready);
  assert.deepEqual(app.effects(), []);
});

sqliteTest("a timeout and a mismatched reply cannot trigger a resend or a false completion", async t => {
  const app = fixture(t);
  const ledger = app.connect("external");
  ledger.claim(claim);
  if (sqlite.DatabaseSync.prototype.setAuthorizer) {
    const local = app.connect();
    assert.deepEqual(local.pendingOperations(), []);
    assert.throws(() => local.runLocal(id, assert.fail), /No matching/);
  } else {
    assert.throws(() => app.connect(), /setAuthorizer/);
  }
  await assert.rejects(ledger.runExternal(id, {
    execute() { throw new Error("timeout"); }, lookup: assert.fail,
  }), /timeout/);
  assert.deepEqual(ledger.getOperation(id), dispatched);
  await assert.rejects(ledger.runExternal(id, {
    execute: assert.fail, lookup: () => ({ operationId: "other", ...completed }),
  }), /mismatch/);
  assert.deepEqual(ledger.getOperation(id), dispatched);
  const denied = { status: "failed", code: "declined" };
  const result = await ledger.runExternal(id, {
    execute: assert.fail, lookup: key => ({ operationId: key, ...denied }),
  });
  assert.deepEqual(result, denied);
  ledger.close();
  const next = app.connect("external");
  assert.deepEqual(await next.runExternal(id, { execute: assert.fail, lookup: assert.fail }), denied);
  assert.deepEqual(next.pendingOperations(), []);
  assert.equal(next.claim({ ...claim, operationId: "new" }), "duplicateEvidence");
});

sqliteTest("the first reconciled result survives a late conflicting response", async t => {
  const app = fixture(t);
  const sender = app.connect("external");
  const other = app.connect("external");
  sender.claim(claim);
  const late = Promise.withResolvers();
  const first = sender.runExternal(id, { execute: () => late.promise, lookup: assert.fail });
  assert.deepEqual(other.getOperation(id), dispatched);
  const second = await other.runExternal(id, {
    execute: assert.fail, lookup: key => ({ operationId: key, ...completed }),
  });
  assert.deepEqual(second, completed);
  late.resolve({ operationId: id, ...failed });
  assert.deepEqual(await first, completed);
  assert.deepEqual(sender.getOperation(id), completed);
});
