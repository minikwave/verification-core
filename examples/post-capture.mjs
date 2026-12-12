import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createCaptureLedger, decideCapture } from "@minikwave/verification-core";

export { decideCapture };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const policy = process.env.VERIFICATION_CORE_CAPTURE_POLICY;
  if (Array.isArray(input.attempts)) {
    const ledger = createCaptureLedger();
    const attempts = input.attempts.map(({ capture, operationId, nowMs, maxAgeMs }) =>
      decideCapture(capture, "USD", policy, { operationId, nowMs, maxAgeMs, ledger }));
    console.log(JSON.stringify({ attempts }));
  } else {
    console.log(JSON.stringify(decideCapture(input, "USD", policy)));
  }
}
