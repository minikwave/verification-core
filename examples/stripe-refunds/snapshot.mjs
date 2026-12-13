import { pathToFileURL } from "node:url";
// Application-level SQLite backup. A Railway volume snapshot is a separate layer.
// Only use private directories and an independently retained digest.
import { verifyRefundSnapshot } from "@minikwave/verification-core/sqlite";
import * as sqlite from "node:sqlite";
const { DatabaseSync } = sqlite;
import { createHash } from "node:crypto";
import { createReadStream, existsSync, openSync, closeSync, fsyncSync, linkSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";

async function hash(path) {
  const h = createHash("sha256");
  for await (const data of createReadStream(path)) h.update(data);
  return h.digest("hex");
}
function verify(path) {
  const db = new DatabaseSync(path,{readOnly:true});
  try {
    if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok" ||
        db.prepare("PRAGMA foreign_key_check").get() ||
        db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('rw_jobs','rw_entries','rw_cases','rw_history')").get().n !== 4)
      throw Error("Invalid refund backup");
  } finally { db.close(); }
}
const exists = path => ["","-wal","-shm","-journal"].some(s=>existsSync(path+s));

export async function snapshot(source, target, expected) {
  if (!source || !target || exists(target)) throw Error("Use a fresh destination");
  if (expected !== undefined && (!/^[0-9a-f]{64}$/.test(expected) || await hash(source)!==expected ||
      ["-wal","-shm","-journal"].some(s=>existsSync(source+s)))) throw Error("Backup digest or sidecar mismatch");
  const tmp = target + "." + randomUUID();
  closeSync(openSync(tmp,"wx",0o600));
  try {
    if (expected === undefined) {
      const sourceDb = new DatabaseSync(source,{readOnly:true});
      try {
        if (typeof sqlite.backup === "function") await sqlite.backup(sourceDb,tmp);
        else sourceDb.prepare("VACUUM INTO ?").run(tmp);
      } finally { sourceDb.close(); }
      // Backups are standalone files, even when the source uses WAL.
      const copy = new DatabaseSync(tmp);
      try { copy.exec("PRAGMA journal_mode=DELETE"); } finally { copy.close(); }
    } else {
      const { copyFileSync } = await import("node:fs");
      copyFileSync(source,tmp);
      if (await hash(tmp)!==expected) throw Error("Backup changed during restore");
    }
    verify(tmp);
    verifyRefundSnapshot(tmp);
    const fd = openSync(tmp,"r+");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    const digest=await hash(tmp);
    if (exists(target)) throw Error("Destination changed");
    linkSync(tmp,target);
    return digest;
  } finally { unlinkSync(tmp); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [mode, source, target, digest] = process.argv.slice(2);
  if ((mode==="backup" && process.argv.length===5) || (mode==="restore" && process.argv.length===6))
    console.log(await snapshot(source,target,digest));
  else throw Error("Use backup SOURCE NEW_FILE or restore BACKUP NEW_FILE TRUSTED_SHA256");
}
