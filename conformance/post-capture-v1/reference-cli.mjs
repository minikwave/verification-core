import { readFileSync } from "node:fs";
import { createCaptureLedger, verifyCapture } from "./reference.mts";

const input = JSON.parse(readFileSync(0, "utf8"));
const policy = process.env.VERIFICATION_CORE_CAPTURE_POLICY;
if (Array.isArray(input.attempts)) {
  const ledger = createCaptureLedger();
  const attempts = input.attempts.map(({ capture, operationId, nowMs, maxAgeMs }) =>
    verifyCapture(capture, policy, "USD", { operationId, nowMs, maxAgeMs, ledger }));
  console.log(JSON.stringify({ attempts }));
} else {
  console.log(JSON.stringify(verifyCapture(input, policy)));
}
