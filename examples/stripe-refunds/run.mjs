import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqliteAdjustmentLedger } from "@minikwave/verification-core/sqlite";
import { journal, request, reconcile } from "./journal.mjs";
import { stripe } from "./provider.mjs";

// A one-operation loopback relay allows a genuine socket loss after Stripe success.
// The relay does not cache POST results and recovery has no POST route.
async function launch(file, provider, order, input, mode) {
  const token = "/" + randomUUID();
  let child, result, failure, sends = 0;
  const relay = createServer(async (req, res) => {
    try {
      assert.equal(req.url, token);
      if (req.method === "POST") {
        assert.ok(["drop", "kill", "after-confirm", "normal"].includes(mode));
        assert.equal(++sends, 1);
        let op = "";
        for await (const part of req) op += part;
        assert.equal(op, input.operationId);
        await provider.send(order, input);
        if (mode === "kill") child.kill("SIGKILL");
        if (mode === "drop" || mode === "kill") return res.destroy();
        res.end("ok");
      } else {
        assert.equal(req.method, "GET");
        res.end(JSON.stringify(await provider.read(order)));
      }
    } catch (e) {
      failure = e;
      res.destroy();
    }
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  try {
    const url = "http://127.0.0.1:" + relay.address().port + token;
    child = fork(new URL("./worker.mjs", import.meta.url), [file, url, mode, input.operationId],
      { env: {}, execArgv: [], silent: true, timeout: 100000 });
    child.on("message", message => { result = message; });
    const [exit, signal] = await once(child, "close");
    if (failure) throw failure;
    if (mode === "kill" || mode === "after-confirm") {
      assert.ok(signal === "SIGKILL" || (process.platform === "win32" && exit !== 0));
      assert.equal(result, undefined);
      result = "killed";
    } else assert.equal(exit, 0);
    assert.equal(sends, ["retry", "recover"].includes(mode) ? 0 : 1);
    return result;
  } finally {
    relay.closeAllConnections();
    relay.close();
  }
}

export async function run(provider, log = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), "refund-check-"));
  const file = join(dir, "journal.sqlite"), scope = randomUUID();
  const db = journal(file);
  let count = 0;
  const receipts = [];
  try {
    for (const [label, steps] of [
      ["full", [[1000, "drop"]]],
      ["split", [[300, "kill"], [300, "after-confirm"], [400, "normal"]]],
    ]) {
      const order = await provider.create(scope + "-" + label);
      assert.equal(reconcile(order, [], await provider.read(order))?.size, 0);
      let remaining = 1000;
      for (const [amount, mode] of steps) {
        const input = request(order, mode, amount);
        db.enqueue(order, input);
        const first = await launch(file, provider, order, input, mode);
        if (mode !== "normal") {
          assert.equal(first, mode === "drop" ? "disconnected" : "killed");
          assert.deepEqual(db.pending(), [input.operationId]);
          assert.equal(db.postings().length, count);
          const results = await Promise.all([1, 2].map(() => launch(file, provider, order, input, "recover")));
          assert.deepEqual(results.sort(), ["posted", "retry"]);
        } else assert.equal(first, "posted");
        assert.equal(await launch(file, provider, order, input, "retry"), "retry");
        remaining -= amount;
        const ledger = openSqliteAdjustmentLedger(file, order);
        try {
          const retry = ledger.reserve(input);
          assert.deepEqual([retry.code, retry.dispatch, retry.remainingMinor, retry.status],
            ["retry", false, String(remaining), remaining ? "partial" : "refunded"]);
          assert.equal(ledger.reserve({ ...input, operationId: "other" }).code, "duplicateAdjustment");
          const other = request(order, "other", amount);
          other.receipt.evidenceId = input.receipt.evidenceId;
          assert.equal(ledger.reserve(other).code, "duplicateEvidence");
          if (remaining) assert.equal(ledger.reserve(request(order, "over", remaining + 1)).code, "overBalance");
        } finally { ledger.close(); }
        count++;
        const rows = db.postings();
        assert.equal(rows.length, count);
        assert.equal(rows.at(-1).operation, input.operationId);
        assert.equal(rows.at(-1).amount, amount);
        assert.deepEqual(db.pending(), []);
        assert.equal(provider.calls.refunds, count);
        log({ mode, amount, remaining, posts: count, posted: rows.length, pending: 0 });
      }
      const history = await provider.read(order);
      const match = reconcile(order, db.jobs(order.orderId), history);
      assert.equal(match?.size, steps.length);
      assert.equal(history.charge.amount_refunded, 1000);
      for (const [op, id] of match) {
        assert.equal(db.postings().find(row => row.operation === op)?.refund_id, id);
        receipts.push(id);
      }
    }
    assert.equal(new Set(receipts).size, 4);
    assert.equal(db.postings().reduce((s, row) => s + row.amount, 0), 2000);
    assert.equal(provider.calls.intents, 2);
    return { ...provider.calls, unique: receipts.length, posted: count, usdMinor: 2000, pending: 0,
      digest: createHash("sha256").update(JSON.stringify(receipts.sort())).digest("hex") };
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function sandbox(key) {
  const report = await run(stripe(key), event => console.log("REFUND_STEP", JSON.stringify(event)));
  console.log("STRIPE_REFUND_PASS", JSON.stringify(report));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv[2] !== "--stripe") throw Error("Explicit sandbox opt-in required");
    await sandbox(process.env.STRIPE_SANDBOX_KEY);
  } catch (e) {
    console.error("STRIPE_REFUND_FAIL", /^Stripe [a-z]+ HTTP \d{3}$/.test(e.message) ? e.message : "incomplete");
    process.exitCode = 1;
  }
}
