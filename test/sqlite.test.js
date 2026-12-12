import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { decideCapture } from "@minikwave/verification-core";

const sqlite = process.getBuiltinModule?.("node:sqlite");
const sqliteTest = sqlite ? test : test.skip;
const { openSqliteCaptureLedger } = sqlite ? await import("@minikwave/verification-core/sqlite") : {};
const policies = ["receipt-or-payment", "receipt-only"];

function databasePath(t) {
  const dir = mkdtempSync(join(tmpdir(), "verification-core-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return join(dir, "claims.sqlite");
}

function capture(key) {
  const record = { transactionId: key, amountMinor: "200", currency: "USD", issuedAtMs: 1000 };
  return {
    expectedTransactionId: key, expectedAmountMinor: "200",
    receipt: { ...record, evidenceId: `receipt-${key}` },
    payment: { ...record, evidenceId: `payment-${key}` },
  };
}

function fixture(name) {
  return JSON.parse(readFileSync(new URL(`../conformance/post-capture-v1/${name}`, import.meta.url), "utf8"));
}

for (const policy of policies) {
  sqliteTest(`SQLite replays every reuse scenario under ${policy}`, t => {
    const overrides = fixture("policy-overrides.json")[policy];
    for (const { id, input, expected } of fixture("reuse-cases.json").cases) {
      const ledger = openSqliteCaptureLedger(databasePath(t));
      try {
        const attempts = input.attempts.map(({ capture, operationId, nowMs, maxAgeMs }) =>
          decideCapture(capture, "USD", policy, { operationId, nowMs, maxAgeMs, ledger }));
        assert.deepEqual({ attempts }, overrides[id] ?? expected, id);
      } finally {
        ledger.close();
      }
    }
  });
}

sqliteTest("a failed second insert rolls back the operation and every evidence ID", t => {
  const filename = databasePath(t);
  const ledger = openSqliteCaptureLedger(filename, { busyTimeoutMs: 0 });
  const admin = new sqlite.DatabaseSync(filename);
  const check = () => decideCapture(capture("pair"), "USD", "receipt-only",
    { operationId: "order", ledger, nowMs: 1050, maxAgeMs: 100 });
  try {
    admin.exec(`CREATE TRIGGER stop_second BEFORE INSERT ON capture_evidence
      WHEN NEW.evidence_id = 'payment-pair' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
    assert.deepEqual(check().failedChecks, ["ledger"]);
    assert.equal(admin.prepare("SELECT count(*) AS n FROM capture_operations").get().n, 0);
    assert.equal(admin.prepare("SELECT count(*) AS n FROM capture_evidence").get().n, 0);
    admin.exec("DROP TRIGGER stop_second");
    admin.exec("BEGIN IMMEDIATE");
    assert.deepEqual(check().failedChecks, ["ledger"]);
    admin.exec("ROLLBACK");
    assert.equal(check().use, "first-use");
    assert.equal(check().use, "retry");
  } finally {
    admin.close();
    ledger.close();
  }
  assert.deepEqual(check().failedChecks, ["ledger"]);
});

sqliteTest("refuse temporary databases and invalid lock timeouts", () => {
  for (const path of ["", ":memory:", " "]) assert.throws(() => openSqliteCaptureLedger(path), TypeError);
  for (const busyTimeoutMs of [-1, 0.5, Infinity, 2147483648]) {
    assert.throws(() => openSqliteCaptureLedger("unused.sqlite", { busyTimeoutMs }), RangeError);
  }
});

function launch(filename) {
  return fork(new URL("../fixtures/sqlite-worker.mjs", import.meta.url), [filename], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
}

async function receive(worker) {
  const [message] = await once(worker, "message", { signal: AbortSignal.timeout(30000) });
  return message;
}

async function stop(workers) {
  await Promise.all(workers.map(async worker => {
    if (worker.exitCode !== null || worker.signalCode !== null) return;
    const exited = once(worker, "exit");
    worker.kill("SIGKILL");
    await exited;
  }));
}

async function race(db, workers, requests) {
  // Hold a writer lock until every separate process is ready to claim.
  db.exec("BEGIN IMMEDIATE");
  let results;
  try {
    const waiting = workers.map(receive);
    workers.forEach((worker, i) => worker.send({ ...requests[i], barrier: true }));
    for (const message of await Promise.all(waiting)) assert.equal(message.readyToClaim, true);
    results = workers.map(receive);
  } finally {
    db.exec("ROLLBACK");
  }
  return Promise.all(results);
}

sqliteTest("eight processes admit one first use and retain ownership across a restart", async t => {
  const filename = databasePath(t);
  const workers = Array.from({ length: 8 }, () => launch(filename));
  const winners = [];
  try {
    const pids = (await Promise.all(workers.map(receive))).map(reply => reply.pid);
    assert.equal(new Set(pids).size, workers.length);
    t.diagnostic(`workers=${pids.join(",")}`);
    const db = new sqlite.DatabaseSync(filename);
    try {
      for (const policy of policies) {
        for (const sharedOperation of [true, false]) {
          const key = policy + (sharedOperation ? "-same" : "-distinct");
          const requests = workers.map((_, i) => ({
            input: capture(key), policy, operationId: sharedOperation ? key : key + i, nowMs: 1050,
          }));
          const answers = await race(db, workers, requests);
          const first = answers.filter(answer => answer.use === "first-use");
          assert.deepEqual(first, [{ mayContinue: true, failedChecks: [], use: "first-use" }]);
          const expected = sharedOperation
            ? { mayContinue: true, failedChecks: [], use: "retry" }
            : { mayContinue: false, failedChecks: ["duplicateEvidence"], use: "rejected" };
          for (const answer of answers) if (answer !== first[0]) assert.deepEqual(answer, expected);
          const winner = answers.indexOf(first[0]);
          winners.push(requests[winner]);
          t.diagnostic(`${key} first-use=1 pid=${pids[winner]} ${sharedOperation ? "retry" : "duplicateEvidence"}=7`);
        }
      }
      assert.equal(db.prepare("SELECT count(*) AS n FROM capture_operations").get().n, 4);
      assert.equal(db.prepare("SELECT count(*) AS n FROM capture_evidence").get().n, 8);
      assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    } finally {
      db.close();
    }
  } finally {
    await stop(workers);
  }

  const restarted = launch(filename);
  try {
    const { pid } = await receive(restarted);
    const ask = async request => {
      const reply = receive(restarted);
      restarted.send(request);
      return reply;
    };
    for (const request of winners) {
      assert.deepEqual(await ask({ ...request, nowMs: 1100 }), { mayContinue: true, failedChecks: [], use: "retry" });
      assert.deepEqual((await ask({ ...request, operationId: "other" })).failedChecks, ["duplicateEvidence"]);
      assert.deepEqual((await ask({ ...request, input: capture("changed") })).failedChecks, ["retryConflict"]);
      assert.deepEqual((await ask({ ...request, nowMs: 1101 })).failedChecks, ["staleEvidence"]);
    }
    t.diagnostic(`restart pid=${pid} retry=4 duplicateEvidence=4 retryConflict=4 staleEvidence=4`);
  } finally {
    await stop([restarted]);
  }
});
