import { readFileSync } from "node:fs";
import { verifyCapture } from "./reference.mts";

const input = JSON.parse(readFileSync(0, "utf8"));
console.log(JSON.stringify(verifyCapture(input, process.env.VERIFICATION_CORE_CAPTURE_POLICY)));
