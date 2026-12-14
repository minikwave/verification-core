import test from "node:test";
import assert from "node:assert/strict";
import {caseLine,checkCase} from "../scripts/check-case.mjs";
import {replay} from "../examples/replay.mjs";

test("all public case files reproduce against both policies", () => {
  const cases = replay().cases;
  assert.equal(cases.length,52);
  for (const {id} of cases) assert.equal(checkCase(Buffer.from(caseLine(id))),id);
});

test("one mismatched attempt, order, policy or input invalidates the whole comparison", () => {
  const line = caseLine("fallback-retry-and-reuse");
  for (const mutate of [
    r => r.id = "unknown",
    r => r.id = "bound-fallback",
    r => r.inputSha256 = "0".repeat(64),
    r => r.canExecute = true,
    r => r.externalAdoption = true,
    r => r.policies.reverse(),
    r => r.policies.pop(),
    r => r.policies[1].attempts.reverse(),
    r => r.policies[0].attempts[0].failedChecks.push("changed"),
    r => r.policies[1].attempts[0].mayContinue = false,
    r => r.policies[1].attempts[1].use = "first-use",
    r => r.note = "private"
  ]) {
    const v = JSON.parse(line);
    mutate(v);
    assert.throws(() => checkCase(Buffer.from(JSON.stringify(v) + "\n")));
  }
  for (const raw of [line + line,line.replace("{",'{"synthetic":true,'),line.trim(),"x".repeat(16385)]) {
    assert.throws(() => checkCase(Buffer.from(raw)));
  }
});
