// Read-only verification of the existing synthetic Railway drill. The marker
// is a separate exclusive file written only after the platform backup finishes.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
const sha = s => createHash("sha256").update(s).digest("hex");
const root = "/data/verification-synthetic-v1";
const file = root + "/work.sqlite", marker = root + "/after-backup-v1";
const mode = process.argv[2];
const log = data => console.log("WATCH",JSON.stringify(data));
try {
  const { RAILWAY_VOLUME_MOUNT_PATH: path, RAILWAY_VOLUME_NAME: name,
    RAILWAY_REPLICA_ID: instance, RAILWAY_DEPLOYMENT_ID: deployment } = process.env;
  assert.ok(["--mark","--probe"].includes(mode) && path === "/data" && name && instance && deployment);
  assert.ok(readFileSync("/proc/self/mountinfo","utf8").includes(" /data "));
  process.setgroups([]);
  process.setgid(65534);
  process.setuid(65534);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON; BEGIN");
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    const rows = sql => db.prepare(sql).all();
    const experiment = db.prepare("SELECT run,digest FROM experiment").get();
    const entries = rows("SELECT * FROM rw_entries ORDER BY rowid");
    const cases = rows("SELECT * FROM rw_cases WHERE resolved IS NULL ORDER BY opened,op");
    const history = rows("SELECT * FROM rw_history ORDER BY seq");
    const jobs = rows("SELECT * FROM rw_jobs ORDER BY rowid");
    const ledger = sha(JSON.stringify([entries, cases, history])).slice(0,20);
    assert.equal(ledger, experiment.digest);
    assert.equal(cases.length,2);
    assert.ok(cases.every(c=>c.owner));
    assert.deepEqual(jobs.map(j=>j.status),["failed","succeeded","unknown","succeeded"]);
    assert.deepEqual(entries.map(e=>e.minor).sort(),["-300","1000","300","400"]);
    db.exec("ROLLBACK");
    if (mode === "--mark") writeFileSync(marker, ledger, { flag:"wx", mode:0o600, flush:true });
    if (existsSync(marker)) assert.equal(readFileSync(marker,"utf8"),ledger);
    log({event:"snapshot",volume:sha(name).slice(0,20),instance:sha(instance).slice(0,20),
      deployment:sha(deployment).slice(0,20),run:sha(experiment.run).slice(0,20),
      integrity:true,entries:entries.length,owned:cases.length,net:1400,
      ledger,content:sha(JSON.stringify([jobs,entries,cases,history])),marker:existsSync(marker)});
  } finally { db.close(); }
} catch (e) {
  log({event:"stopped",line:e.stack?.match(/restore-probe\.mjs:(\d+)/)?.[1]});
  process.exitCode = 1;
}
