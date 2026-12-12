// Synthetic single-order application. Only the parent test chooses a crash point.
import { once } from "node:events";
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { decideCapture } from "@minikwave/verification-core";
import { openSqliteCaptureLedger } from "@minikwave/verification-core/sqlite";

const [, , file, policy, mode, point, provider] = process.argv;
const ledger = openSqliteCaptureLedger(file, { workMode: mode, busyTimeoutMs: 15000 });
const operationId = "order-1";
const receipt = {
  transactionId: "tx-1", evidenceId: "receipt-1", issuedAtMs: 1000, currency: "USD", amountMinor: "200",
};
const input = { expectedTransactionId: "tx-1", expectedAmountMinor: "200", receipt };

function pause(stage) {
  if (stage !== point) return;
  process.send({ stage });
  // Block even inside the synchronous SQLite callback until the parent kills us.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);
  process.exit(2);
}

async function work(id) {
  if (id !== operationId) throw new Error("Unknown application order");
  if (mode === "external") {
    return ledger.runExternal(id, {
      async execute(key) {
        pause("external-before-send");
        const response = await fetch(provider + "/" + key, { method: "POST" });
        const reply = await response.json();
        pause("external-committed");
        return reply;
      },
      async lookup(key) {
        return (await fetch(provider + "/" + key)).json();
      },
    });
  }
  return ledger.runLocal(id, ({ run }) => {
    // Out-of-band instrumentation counts callback entries, even if killed.
    appendFileSync(file + ".attempts", process.pid + "\n");
    run("INSERT INTO effects VALUES (?, 'fulfill')", id);
    pause("local-midway");
    if (point === "failed") throw new Error("synthetic business failure");
    run("INSERT INTO effects VALUES (?, 'audit')", id);
    return { order: id };
  });
}

// A startup barrier lets two replacement servers discover the same pending ID.
const pending = ledger.pendingOperations();
process.send({ pending });
await once(process, "message");
for (const id of pending) await work(id);

const server = createServer(async (request, response) => {
  const decision = decideCapture(input, "USD", policy, {
    operationId, nowMs: 1050, maxAgeMs: 100, ledger,
  });
  if (!decision.mayContinue) {
    response.writeHead(409).end(JSON.stringify(decision));
    return;
  }
  pause("admitted");
  const outcome = await work(operationId);
  pause("local-committed");
  pause("failed");
  response.end(JSON.stringify({ use: decision.use, outcome }));
});
server.listen(0, "127.0.0.1", () => process.send({ port: server.address().port }));
