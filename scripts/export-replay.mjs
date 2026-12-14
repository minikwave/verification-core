// Export only the fixed, public replay inputs. No package installation or network.
import { copyFileSync, constants, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
export const inputs = Object.freeze([
  "package.json",
  "LICENSE",
  "src/index.js",
  "src/capture-use.js",
  "src/adjustments.js",
  "examples/replay.mjs",
  "scripts/railway-proof.mjs",
  "scripts/check-case.mjs",
  "test/railway-proof.test.mjs",
  "conformance/post-capture-v1/cases.json",
  "conformance/post-capture-v1/binding-cases.json",
  "conformance/post-capture-v1/reuse-cases.json",
  "conformance/post-capture-v1/policy-overrides.json"
]);
export function exportReplay(destination) {
  const dir = resolve(destination);
  mkdirSync(dir, { mode: 0o700 }); // Never reuse or overwrite a directory.
  const checksums = [];
  for (const name of inputs) {
    const source = join(root, name), output = join(dir, name);
    if (!lstatSync(source).isFile()) throw Error("Expected a regular source file");
    mkdirSync(dirname(output), {recursive: true});
    copyFileSync(source, output, constants.COPYFILE_EXCL);
    const digest = createHash("sha256").update(readFileSync(output)).digest("hex");
    checksums.push(digest + "  " + name);
  }
  writeFileSync(join(dir, "SHA256SUMS.txt"), checksums.join("\n") + "\n", {flag: "wx"});
  return checksums.length;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length !== 3 || !process.argv[2]) throw Error("Expected a new destination");
    console.log("Exported", exportReplay(process.argv[2]), "files plus checksums. Run node examples/replay.mjs in that directory.");
  } catch {
    console.error("Export failed. Use a new directory under a trusted parent. Discard any incomplete export.");
    process.exitCode = 1;
  }
}
