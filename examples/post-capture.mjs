import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { decideCapture } from "@minikwave/verification-core";

export { decideCapture };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = JSON.parse(readFileSync(0, "utf8"));
  console.log(JSON.stringify(decideCapture(input, "USD", process.env.VERIFICATION_CORE_CAPTURE_POLICY)));
}
