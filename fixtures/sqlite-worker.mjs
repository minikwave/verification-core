import { decideCapture } from "@minikwave/verification-core";
import { openSqliteCaptureLedger } from "@minikwave/verification-core/sqlite";

const ledger = openSqliteCaptureLedger(process.argv[2], { busyTimeoutMs: 15000 });
process.on("message", ({ input, policy, operationId, nowMs, barrier }) => {
  if (barrier) process.send({ readyToClaim: true });
  const decision = decideCapture(input, "USD", policy, { ledger, operationId, nowMs, maxAgeMs: 100 });
  process.send(decision);
});
process.on("disconnect", () => ledger.close());
process.send({ pid: process.pid });
