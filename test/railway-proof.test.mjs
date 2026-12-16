import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { summary, check, matrix } from "../scripts/railway-proof.mjs";
import { replay } from "../examples/replay.mjs";

test("decision matrix is deterministic, complete and scoped to synthetic case results", () => {
  const {data,sha256}=matrix();
  assert.equal(createHash("sha256").update(JSON.stringify(data)).digest("hex"),sha256);
  assert.deepEqual(matrix(),{data,sha256});
  assert.equal(data.rows.length,52);
  assert.deepEqual(data.rows.map(r=>r[0]),replay().cases.map(r=>r.id).sort());
  assert.equal(data.rows.reduce((sum,[,a,b])=>sum+a.length+b.length,0),150);
  assert.deepEqual([data.synthetic,data.canExecute,data.externalAdoption],[true,false,false]);
  assert.equal(data.schema,"verification-core/decision-matrix-v1");
});
const sha = "a".repeat(40);
const line = summary(sha);

test("single-line receipt covers the full deterministic replay and declares its limits", () => {
  const item = JSON.parse(line);
  assert.equal(item.scenarios, 52);
  assert.equal(item.evaluations, 104);
  assert.equal(item.replaySha256, createHash("sha256").update(JSON.stringify(replay())).digest("hex"));
  assert.equal(item.synthetic, true);
  assert.equal(item.canExecute, false);
  assert.equal(item.externalAdoption, false);
  for (const eol of ["", "\n", "\r\n"]) {
    assert.equal(check(sha, line + eol), true);
    assert.equal(check(sha, "REPLAY_JSON " + line + eol), true);
  }
  assert.equal(check(sha, "REPLAY_JSON REPLAY_JSON " + line), false);
});

test("local builds, short revisions and unintended claims cannot pass comparison", () => {
  for (const v of ["local", "", undefined, sha.slice(0, 7), sha + "\n", sha.toUpperCase()])
    assert.throws(() => check(v, line));
  assert.equal(check(sha, summary("local")), false);
  assert.equal(check("b".repeat(40), line), false);
  for (const change of [{synthetic:false}, {externalAdoption:true}, {canExecute:true}, {scenarios:51},
    {evaluations:103}, {replaySha256:"0".repeat(64)}, {comment:"extra"}]) {
    assert.equal(check(sha, JSON.stringify({...JSON.parse(line), ...change})), false);
  }
  for (const altered of ["", line + "\n" + line, line.replace("{", '{"synthetic":true,')])
    assert.equal(check(sha, altered), false);
});
