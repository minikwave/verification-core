// Compare one public synthetic scenario against a separately trusted checkout.
import {createHash} from "node:crypto";
import {readFileSync, statSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {replay} from "../examples/replay.mjs";

const files = ["cases", "binding-cases", "reuse-cases"];
const policies = ["receipt-only", "receipt-or-payment"];
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function caseLine(id) {
  if (typeof id !== "string" || !/^[a-z0-9-]{1,96}$/.test(id)) throw Error("Unexpected case");
  const cases = files.flatMap(name => JSON.parse(readFileSync(new URL(
    "../conformance/post-capture-v1/" + name + ".json", import.meta.url), "utf8")).cases);
  const source = cases.find(row => row.id === id);
  if (!source) throw Error("Unknown case");
  const {decisions} = replay().cases.find(row => row.id === id);
  return JSON.stringify({
    schema: "verification-core/case-v1", synthetic: true, id,
    inputSha256: digest(source.input),
    policies: policies.map(policy => ({policy, attempts: decisions[policy]})),
    canExecute: false, externalAdoption: false,
  }) + "\n";
}

export function checkCase(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 16384) throw Error("Invalid case file");
  const {id} = JSON.parse(bytes.toString("utf8"));
  if (!bytes.equals(Buffer.from(caseLine(id)))) throw Error("Case mismatch");
  return id;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [file,...rest] = process.argv.slice(2);
    if (!file || rest.length) throw Error("Expected one file");
    const info = statSync(file);
    if (!info.isFile() || info.size > 16384) throw Error("Invalid file");
    console.log("SYNTHETIC_CASE_MATCH", checkCase(readFileSync(file)),
      "both policies. No identity, real payment or adoption verified.");
  } catch {
    console.error("Case not confirmed. Use the unmodified download with a matching trusted checkout.");
    process.exitCode = 1;
  }
}
