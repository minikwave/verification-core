#!/usr/bin/env node
// Compare one public synthetic scenario against a trusted checkout or installation.
import {createHash} from "node:crypto";
import {closeSync, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {replay} from "../examples/replay.mjs";

const files = ["cases", "binding-cases", "reuse-cases"];
const policies = ["receipt-only", "receipt-or-payment"];
const limit = 16 * 1024;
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
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > limit) throw Error("Invalid case file");
  const copy = Buffer.from(bytes);
  let id;
  try {
    ({id} = JSON.parse(copy.toString("utf8")));
  } catch {
    // JSON.parse errors can quote the caller's input.
    throw Error("Invalid case file");
  }
  if (!copy.equals(Buffer.from(caseLine(id)))) throw Error("Case mismatch");
  return id;
}

function loadFile(file) {
  if (!statSync(file).isFile()) throw Error("Expected a file");
  const fd = openSync(file, "r");
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size < 1 || info.size > limit) throw Error("Invalid file");
    const bytes = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== info.size) throw Error("File changed");
    return bytes.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

function main(args) {
  const json = args[0] === "--json";
  const result = {schema:"verification-core/case-check-v1", matched:false,
    canExecute:false, externalAdoption:false};
  if (args.length === 1 && args[0] === "--help") {
    console.log("Usage: verification-case [--json] FILE\n" +
      "Check one synthetic Receipt Lab export offline. Exit 0 means the comparison matched. " +
      "Exit 1 means unconfirmed. A match never authorizes payment.");
    return;
  }
  try {
    const [file, ...rest] = json ? args.slice(1) : args;
    if (!file || file.startsWith("-") || rest.length) throw Error("Expected one file");
    const bytes = loadFile(file);
    const id = checkCase(bytes);
    const {policies: decisions} = JSON.parse(bytes.toString("utf8"));
    if (json) {
      console.log(JSON.stringify({...result, matched:true, synthetic:true, id, policies:decisions}));
      return;
    }
    console.log("SYNTHETIC_CASE_MATCH", id, "both policies. No identity, real payment or adoption verified.");
    for (const {policy, attempts} of decisions) {
      console.log(policy, attempts.map(a =>
        (a.use ?? (a.mayContinue ? "continue" : "stop")) +
        (a.failedChecks.length ? " (" + a.failedChecks.join(", ") + ")" : "")
      ).join(" -> "));
    }
  } catch {
    if (json) console.log(JSON.stringify(result));
    else console.error("Case not confirmed. Use the unmodified download with a matching trusted verifier.");
    process.exitCode = 1;
  }
}

// npm creates a symlink in node_modules/.bin on POSIX. Node resolves the
// module URL to its real path but leaves that symlink in process.argv[1].
function isMain(entry) {
  if (!entry) return false;
  if (pathToFileURL(entry).href === import.meta.url) return true;
  try {
    return pathToFileURL(realpathSync(entry)).href === import.meta.url;
  } catch {
    return false;
  }
}
if (isMain(process.argv[1])) main(process.argv.slice(2));
