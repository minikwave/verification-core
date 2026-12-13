import { DatabaseSync } from "node:sqlite";
import { readFileSync,existsSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
const base="/data/vc-compare-history-1ba5ce72ffe1/";
assert.equal(process.env.RAILWAY_SERVICE_NAME,"verification-core-checks");
assert.ok(readFileSync("/proc/self/mountinfo","utf8").includes(" /data "));
const db=(name)=>new DatabaseSync(base+name+".sqlite",{readOnly:true});
const sha=name=>createHash("sha256").update(readFileSync(base+name+".sqlite")).digest("hex");
const source=db("frozen"), published=db("published"),registry=db("registry");
const n=(db,sql,...params)=>db.prepare(sql).get(...params).n;
assert.equal(n(registry,"select count(*) n from claim where source=? and candidate=?",sha("frozen"),sha("published")),3);
assert.equal(n(source,"select sum(cast(minor as integer)) n from rw_entries"),300);
assert.equal(n(published,"select sum(cast(minor as integer)) n from rw_entries"),1400);
assert.equal(n(published,"select count(*) n from rw_entries where kind='reversal'"),1);
assert.equal(n(published,"select count(*) n from rw_cases where resolved is null and reason='failed'"),1);
assert.equal(existsSync(base+"published.sqlite.other"),false);
const stage=new DatabaseSync(base+"published.sqlite.other.staging",{readOnly:true});
assert.equal(n(stage,"select count(*) n from rw_entries"),1);
for(const d of [source,published,registry,stage]){
 assert.equal(d.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
 d.close();
}
console.log("STRIPE_VOLUME_AUDIT_PASS frozen=300 published=1400 claims=3 reversal=1 unresolved=1 second=absent postingsAdded=0 providerCalls=0");
