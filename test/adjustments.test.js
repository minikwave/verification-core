import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { createAdjustmentLedger } from "@minikwave/verification-core";

const sqlite = process.getBuiltinModule?.("node:sqlite");
const { openSqliteAdjustmentLedger } = sqlite ? await import("@minikwave/verification-core/sqlite") : {};
const scenarios = JSON.parse(readFileSync(new URL("../conformance/order-adjustment-v1/scenarios.json", import.meta.url)));
const { order, requests: [request] } = scenarios.find(r => r.id === "partial-retry");
function database(t) {
  const dir = mkdtempSync(join(tmpdir(), "vc-adjust-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "work.sqlite");
}
function observe(o, x) {
  const { action, operationId, adjustmentId, amountMinor } = x;
  return { action, operationId, adjustmentId, amountMinor, status: "succeeded",
    currency:o.currency, transactionId:o.transactionId, orderId:o.orderId };
}

for (const policy of ["receipt-only", "receipt-or-payment"]) {
  for (const persistent of [false, true]) {
    test("adjustments " + policy + (persistent ? " SQLite restart" : " memory"), {skip:persistent && !sqlite}, t => {
      let count = 0;
      assert.equal(scenarios.length, 36);
      for (const row of scenarios) {
        const expected = policy === "receipt-only" ? row.expected : row.supplement ?? row.expected;
        assert.equal(expected.length, row.requests.length);
        const path = persistent && database(t);
        const init = () => persistent ? openSqliteAdjustmentLedger(path, row.order, policy) : createAdjustmentLedger(row.order, policy);
        let ledger = init();
        let left = BigInt(row.order.paidMinor), state = left ? "paid" : "pending";
        for (const [i, input] of row.requests.entries()) {
          count++;
          const result = ledger.reserve(input);
          const effect = ["partial","refunded","cancelled"].includes(expected[i]);
          assert.equal(result.dispatch, effect, row.id);
          if (effect) {
            assert.equal(result.code, "reserved");
            if (persistent) { ledger.close(); ledger = init(); }
            assert.equal(ledger.reserve(input).code, "pending");
            left -= BigInt(input.amountMinor);
            state = expected[i];
          }
          const final = effect ? ledger.confirm(input, observe(row.order, input)) : result;
          assert.deepEqual(final, {code:expected[i], dispatch:false, status:state, remainingMinor:String(left)}, row.id);
          if (persistent) { ledger.close(); ledger = init(); }
        }
        ledger.close?.();
      }
      assert.equal(count, 88);
      console.log("ADJUST PACKAGE PASS", policy, persistent ? "sqlite" : "memory", "36 cases 88 steps");
    });
  }
}

test("confirmation must match the exact reservation, unrelated outcomes stay unresolved", () => {
  const l = createAdjustmentLedger(order);
  const ok = observe(order, request);
  assert.equal(l.confirm(request, ok).code, "noReservation");
  assert.equal(l.reserve(request).dispatch, true);
  for (const k of Object.keys(ok)) {
    assert.equal(l.confirm(request, {...ok, [k]:"wrong"}).code, "unconfirmed");
    assert.equal(l.reserve(request).code, "pending");
  }
  assert.equal(l.confirm(request, ok).remainingMinor, "700");
  assert.equal(l.confirm(request, ok).code, "retry");
  assert.equal(l.reserve(structuredClone(request)).dispatch, false);
  assert.throws(() => createAdjustmentLedger(order,"unknown"));
  const huge = createAdjustmentLedger({...order,paidMinor:"9007199254740993"});
  assert.equal(huge.reserve(request).dispatch,true);
  assert.equal(huge.confirm(request, ok).remainingMinor,"9007199254740693");
});

test("process race and lost acknowledgement", {skip:!sqlite}, async t => {
  const file = database(t);
  const worker = async () => {
    const script = 'import {openSqliteAdjustmentLedger as open} from "@minikwave/verification-core/sqlite";' +
      'const [path,o,x]=JSON.parse(process.argv[1]);const db=open(path,o);' +
      'process.stdout.write(db.reserve(x).code);db.close();';
    const child = spawn(process.execPath, ["--input-type=module","-e",script, JSON.stringify([file,order,request])],
      {stdio:["ignore","pipe","inherit"]});
    let data = "";
    child.stdout.on("data", b=>{data+=b;});
    const [code] = await once(child, "close");
    assert.equal(code,0);
    return data;
  };
  const results = await Promise.all(Array.from({length:8},worker));
  assert.equal(results.filter(x=>x==="reserved").length,1);
  assert.equal(results.filter(x=>x==="pending").length,7);
  assert.throws(() => openSqliteAdjustmentLedger(file,order,"receipt-or-payment"));
  assert.throws(() => openSqliteAdjustmentLedger(file,{...order,paidMinor:"2000"}));
  const again = openSqliteAdjustmentLedger(file,order);
  assert.equal(again.confirm(request,observe(order,request)).remainingMinor,"700");
  again.close();
  assert.equal(await worker(),"retry");
  console.log("ADJUST PACKAGE RACE PASS 8 processes, 1 reservation, 7 pending, 1 retry");
});
