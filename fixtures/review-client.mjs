// Isolated test worker. Host and CLI share a process so SIGKILL also
// interrupts the server handling the operator request.
import { randomBytes } from "node:crypto";
import * as provider from "./review-provider.mjs";

const examples = new URL("../examples/", import.meta.resolve("@minikwave/verification-core"));
const { startReviewHost } = await import(new URL("review-host.mjs", examples));
const [file] = process.argv.splice(2, 1);
const token = randomBytes(32).toString("hex");
const actor = process.argv[2] === "redeliver"
  ? { operatorId: process.env.TEST_OPERATOR, role: "approver" }
  : { operatorId: "observer", role: "reviewer" };
const server = await startReviewHost({
  file, provider, reviewAfterMs: 1,
  resolveOperator: credential => credential === token ? actor : null,
});
try {
  process.env.REVIEW_PORT = String(server.port);
  process.env.REVIEW_TOKEN = token;
  await import(new URL("reconcile.mjs", examples));
} finally {
  await server.close();
}
