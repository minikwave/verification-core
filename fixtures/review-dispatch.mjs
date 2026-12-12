import { decideCapture } from "@minikwave/verification-core";
import { openSqliteCaptureLedger } from "@minikwave/verification-core/sqlite";
import { executeOnce } from "./review-provider.mjs";

const [, , file, policy, operationId, point] = process.argv;
const ledger = openSqliteCaptureLedger(file, { workMode: "external", clock: () => 1000 });
const receipt = {
  transactionId: "tx-" + operationId, currency: "USD", amountMinor: "200",
  issuedAtMs: 1000, evidenceId: "proof-" + operationId,
};
const check = decideCapture({
  expectedAmountMinor: "200", expectedTransactionId: receipt.transactionId, receipt,
}, "USD", policy, { operationId, ledger, nowMs: 1000, maxAgeMs: 100 });
if (check.use !== "first-use") throw new Error("Unexpected admission");
await ledger.runExternal(operationId, {
  idempotency: "operationId",
  async execute(id) {
    if (point === "after-send") await executeOnce(id, 1);
    process.send({ id, point });
    // Keep the process alive until the test forcibly terminates it.
    await new Promise(resolve => process.once("message", resolve));
  },
  lookup() { throw new Error("Unexpected lookup"); },
});
