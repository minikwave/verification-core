// Run only on an authorized operator host. The deployment owns adapter
// configuration, authenticated operator identity and access to this database.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openSqliteCaptureLedger } from "@minikwave/verification-core/sqlite";

const [, , file, command, id, attempt, reference, ...extra] = process.argv;
const arity = new Map([["list", 0], ["history", 1], ["check", 2], ["redeliver", 3]]);
if (!file || !existsSync(file) || !arity.has(command) || extra.length ||
    process.argv.length !== 4 + arity.get(command)) {
  throw new Error("Expected an existing DB followed by list | history ID | check ID ATTEMPT | redeliver ID ATTEMPT REF");
}
const config = process.env;
const ledger = openSqliteCaptureLedger(file, {
  workMode: "external",
  reviewAfterMs: config.REVIEW_AFTER_MS === undefined ? undefined : Number(config.REVIEW_AFTER_MS),
});
try {
  let output;
  switch (command) {
    case "list":
      output = ledger.overdueOperations();
      break;
    case "history":
      output = ledger.reviewHistory(id);
      break;
    default: {
      if (!config.REVIEW_ADAPTER || !config.REVIEW_OPERATOR) {
        throw new Error("Configure REVIEW_ADAPTER and REVIEW_OPERATOR on the operator host");
      }
      const adapter = await import(pathToFileURL(resolve(config.REVIEW_ADAPTER)).href);
      output = await ledger.reconcileExternal(id, {
        operatorId: config.REVIEW_OPERATOR, attempt: Number(attempt), lookup: adapter.lookup,
        redeliver: command === "redeliver" ? { reference, executeOnce: adapter.executeOnce } : undefined,
      });
      // A pending or rejected operation needs attention from the caller.
      if (output.decision !== "completed") process.exitCode = 2;
    }
  }
  console.log(JSON.stringify(output, null, 2));
} finally {
  ledger.close();
}
