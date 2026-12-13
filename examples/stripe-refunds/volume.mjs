import assert from "node:assert/strict";
import { createHash, randomUUID, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync, chownSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";
import { openSqliteRefundWatch } from "@minikwave/verification-core/sqlite";
import { stripe } from "./provider.mjs";
import { request } from "./journal.mjs";
import { temporary } from "./temporary.mjs";
import { observation } from "./lifecycle.mjs";

import { fixture } from "./fixture.mjs";

const offline = process.argv[3] === "--fixture";
// Each scope is a separate, explicitly authorized synthetic test with fresh charges.
// Keep the same scope for seed, recovery and audit. Never use it to retry a payment.
const selectors = process.argv.filter(x => x.startsWith("--experiment="));
const scope = selectors[0]?.slice("--experiment=".length) ?? "v1";
if (selectors.length > 1 || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(scope)) throw Error("Invalid test scope");
const root = "/data/verification-" + (offline ? "synthetic-" : "stripe-") + scope;
const file = root + "/work.sqlite", vault = root + "/temporary.bin";
const hash = value => createHash("sha256").update(value).digest("hex").slice(0, 20);
const log = (event, fields) => console.log("WATCH", JSON.stringify({ event, ...fields }));
const templates = [
  ["late", "pm_card_refundFail", 300],
  ["pending", "pm_card_pendingRefund", 400],
  ["gap", "pm_card_visa", 200],
  ["lost", "pm_card_visa", 1000],
];
const amount = watch => watch.entries().reduce((n, e) => n + Number(e.minor), 0);

function lock(key, wrap, run) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", wrap, nonce);
  cipher.setAAD(Buffer.from(run));
  const bytes = Buffer.concat([cipher.update(key), cipher.final()]);
  writeFileSync(vault, Buffer.concat([nonce, cipher.getAuthTag(), bytes]), { flag: "wx", mode: 0o600, flush: true });
}
function unlock(wrap, run) {
  const bytes = readFileSync(vault);
  const cipher = createDecipheriv("aes-256-gcm", wrap, bytes.subarray(0,12));
  cipher.setAAD(Buffer.from(run));
  cipher.setAuthTag(bytes.subarray(12,28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
}

function inspect(watch, db) {
  const jobs = watch.jobs(), entries = watch.entries(), cases = watch.sweep();
  assert.equal(jobs.length, 4);
  assert.deepEqual(jobs.map(j => j.status), ["failed","succeeded","unknown","succeeded"]);
  assert.ok(!jobs[0].problem && !jobs[1].problem && !jobs[3].problem);
  assert.equal(new Set(jobs.map(j => j.refund).filter(Boolean)).size, 3);
  assert.deepEqual(entries.map(e => e.minor).sort(), ["-300","1000","300","400"]);
  assert.equal(amount(watch), 1400);
  assert.equal(cases.length, 2);
  assert.ok(cases.every(c => c.owner === "qa-operator"));
  assert.equal(db.prepare("SELECT sum(sent) AS n FROM fixture").get().n, 3);
  for (const job of jobs) {
    assert.equal(watch.reserve(job.order, job.input), "retry");
    assert.equal(watch.reserve(job.order, { ...job.input, operationId: "duplicate" }), "conflict");
  }
  return { orders: jobs.length, uniqueRefunds: 3, posted: entries.length - 1, reversed: 1,
    net: amount(watch), open: cases.length, owned: cases.filter(c => c.owner).length,
    pendingSuccess: true, failedNeedsRefund: true, missingNeedsReview: true,
    postAttempts: 3, ledger: hash(JSON.stringify([entries, cases, watch.history()])) };
}

async function main() {
  const phase = process.argv[2];
  const { RAILWAY_VOLUME_MOUNT_PATH: mount, RAILWAY_DEPLOYMENT_ID: deployment,
    RAILWAY_REPLICA_ID: replica, RAILWAY_VOLUME_NAME: volume } = process.env;
  if (mount !== "/data" || !deployment || !replica || !volume ||
      !readFileSync("/proc/self/mountinfo","utf8").includes(" /data ")) throw Error("mount");
  if (!["--temporary","--recover","--audit"].includes(phase)) throw Error("mode");
  process.umask(0o077);
  if (phase === "--temporary" && !existsSync(root)) {
    mkdirSync(root, { mode: 0o700 });
    chownSync(root, 65534, 65534);
  }
  process.setgroups([]);
  process.setgid(65534);
  process.setuid(65534);
  const identity = { deployment: hash(deployment), instance: hash(replica), volume: hash(volume) };
  log("mounted", { ...identity, source: offline ? "fixture" : "stripe" });
  // After a provisioning error, an operator can explicitly retry one empty
  // experiment. A populated file or an existing vault never permits new sends.
  const retry = phase === "--temporary" && !offline && process.argv[4] === "--retry-empty";
  const retryMarker = root + "/provision-attempt";
  if (phase === "--temporary" && existsSync(file) && (!retry || existsSync(retryMarker))) {
    log("guarded", { dispatch: false });
    // A guarded restart did not complete the drill. Require explicit evidence.
    return;
  }
  if (retry && !existsSync(file)) throw Error("guard");
  if (phase !== "--temporary" && !existsSync(file)) throw Error("guard");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA synchronous=FULL; PRAGMA busy_timeout=10000");
  const watch = openSqliteRefundWatch(file, { reviewAfterMs: 60000 });
  const wrap = Buffer.from(process.env.VC_QA_WRAP || "", "hex");
  delete process.env.VC_QA_WRAP;
  try {
    if (phase === "--temporary") {
      if (!offline) assert.equal(wrap.length, 32);
      let run = randomUUID();
      if (retry) {
        const saved = db.prepare("SELECT * FROM experiment").all();
        if (existsSync(vault) || saved.length !== 1 || saved[0].digest || saved[0].replacement ||
            db.prepare("SELECT count(*) AS n FROM fixture").get().n !== 0 ||
            watch.jobs().length || watch.entries().length || watch.history().length) throw Error("guard");
        writeFileSync(retryMarker, "attempted", { flag: "wx", mode: 0o600, flush: true });
        run = saved[0].run;
        db.prepare("UPDATE experiment SET start=?").run(JSON.stringify(identity));
        log("emptyConfirmed", { attempts: 0, jobs: 0 });
      } else {
        db.exec(`CREATE TABLE experiment(run TEXT, start TEXT, replacement TEXT, digest TEXT);
          CREATE TABLE fixture(label TEXT PRIMARY KEY, charge TEXT, sent INTEGER NOT NULL);`);
        db.prepare("INSERT INTO experiment VALUES(?,?,NULL,NULL)").run(run, JSON.stringify(identity));
      }
      let provider;
      if (offline) provider = fixture(root, false);
      else {
        const key = process.argv[3] === "--test-key" ? process.env.STRIPE_SANDBOX_KEY : temporary(process.argv[3]);
        provider = stripe(key);
        lock(key, wrap, run);
      }
      for (const [label, method, minor] of templates) {
        const order = await provider.create(run + "-" + label, method);
        const input = request(order, label, minor);
        assert.equal(watch.reserve(order, input), "reserved");
        db.prepare("INSERT INTO fixture VALUES(?,?,0)").run(label, order.charge);
        if (label === "gap") continue; // Simulate loss before a dispatch is known.
        db.prepare("UPDATE fixture SET sent=1 WHERE label=?").run(label);
        const status = await provider.send(order, input, true);
        if (label === "lost") {
          log("interrupted", { run: hash(run), received: status, attempts: provider.calls.refunds,
            local: watch.jobs().at(-1).status, net: amount(watch) });
          await pause(500);
          process.kill(process.pid, "SIGKILL");
          return;
        }
        const job = watch.jobs().at(-1);
        const proof = observation(job, order.charge, await provider.read(order, true));
        const observed = watch.observe(input.operationId, job.version, proof);
        log("initial", { label, status, observed, net: amount(watch) });
        assert.equal(observed, label === "late" ? "succeeded" : "pending");
      }
      return;
    }
    const saved = db.prepare("SELECT * FROM experiment").get();
    assert.ok(saved);
    const start = JSON.parse(saved.start);
    assert.notEqual(start.instance, identity.instance);
    assert.notEqual(start.deployment, identity.deployment);
    assert.equal(start.volume, identity.volume);
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    log("reopened", { run: hash(saved.run), differentInstance: true, differentDeployment: true, integrity: true });
    if (phase === "--audit") {
      const previous = JSON.parse(saved.replacement);
      assert.notEqual(identity.instance, previous.instance);
      assert.notEqual(identity.deployment, previous.deployment);
      assert.ok(!existsSync(vault));
      const report = inspect(watch, db);
      assert.equal(report.ledger, saved.digest);
      log("audit", { ...report, noCredential: true });
      return;
    }

    assert.ok(!saved.digest && (offline || Date.now() - statSync(vault).mtimeMs < 3600000));
    const provider = offline ? fixture(root, true) : stripe(unlock(wrap, saved.run));
    const charges = new Map(db.prepare("SELECT * FROM fixture").all().map(x => [x.label, x.charge]));
    assert.equal(charges.size, 4);
    // No payment or refund creation path below. Query successful jobs too.
    let previous = "";
    for (let scan = 0; scan < 55; scan++) {
      const cases = watch.sweep();
      for (const c of cases) if (!c.owner) watch.claim(c.op, "qa-operator");
      for (const [i, job] of watch.jobs().entries()) {
        const label = templates[i][0], charge = charges.get(label);
        assert.equal(job.order.orderId, saved.run + "-" + label);
        const order = { ...job.order, charge };
        let proof = null;
        try {
          const history = await provider.read(order, true);
          proof = observation(job, charge, history);
          if (!proof && history.refunds.length && scan % 5 === 0) {
            const f = history.refunds[0];
            log("held", { label, status: f.status, hasFailureId: !!f.failure_balance_transaction,
              hasReason: !!f.failure_reason, aggregate: history.charge.amount_refunded });
          }
        } catch { log("readUnavailable", { label }); }
        watch.observe(job.input.operationId, job.version, proof);
      }
      const jobs = watch.jobs(), active = watch.sweep();
      const statuses = jobs.map(j => j.status);
      const state = JSON.stringify([statuses,active.map(x=>x.reason)]);
      if (state !== previous) log("scan", { scan, statuses, open: active.length,
        reasons: active.map(x => x.reason), net: amount(watch), sends: provider.calls.refunds });
      const done = jobs[0].status === "failed" && jobs[1].status === "succeeded" &&
        jobs[3].status === "succeeded" && active.length === 2 && active.every(c => c.owner) &&
        active.some(c => c.op === jobs[2].input.operationId && c.reason === "unobserved");
      if (done && previous === state && !jobs.some((j,i)=>i !== 2 && j.problem)) {
        assert.equal(provider.calls.refunds, 0);
        const report = inspect(watch, db);
        db.prepare("UPDATE experiment SET replacement=?,digest=?").run(JSON.stringify(identity),report.ledger);
        if (!offline) unlinkSync(vault);
        log("recovered", { ...report, scans: scan+1, sends: 0, reads: provider.calls, credentialRemoved: !offline,
          unresolvedAgeSeconds: Math.floor((Date.now()-jobs[2].deadline)/1000)+60 });
        return;
      }
      previous = state;
      await pause(10000);
    }
    throw Error("timeout");
  } finally { watch.close(); db.close(); }
}
main().catch(e => {
  const kind = /^(mount|mode|guard|timeout|Stripe [a-z]+ HTTP \d{3})$/.test(e.message) ? e.message :
    ["ERR_ASSERTION","EACCES","ENOENT","ERR_SQLITE_ERROR","EPERM"].includes(e.code) ? e.code : "incomplete";
  log("stopped", { kind, line: e.stack?.match(/volume\.mjs:(\d+)/)?.[1] });
  process.exitCode = 1;
});
