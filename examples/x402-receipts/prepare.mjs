// Online setup only. No external scripts or network calls during the tests.
import { createHash } from "node:crypto";
import { writeFile, mkdir, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const files = [
  [
    "core.tgz",
    "https://github.com/minikwave/verification-core/releases/download/v0.1.0/minikwave-verification-core-0.1.0.tgz",
    "e11537254a1724437d987c117ae126138804c6d06d6c9c416e48df5eae03006a"
  ],
  [
    "sdk.tgz",
    "https://registry.npmjs.org/x402receipts-sdk/-/x402receipts-sdk-1.0.0.tgz",
    "83d3b94921fcb0db06cc9b44399f3a4c5936fe96dbc682aad0cfc6634a4f3a11"
  ],
  [
    "upstream.mts",
    "https://raw.githubusercontent.com/x402receipts/x402receipts/0dbd9eb3d86c3966e538ed6db4c2305d56ed821a/sdk/index.ts",
    "82a4e0b7da33c38386a32191f2382940b2fcb1dcc16ef3662f7d3d59b17982c6"
  ]
];
const local = fileURLToPath(new URL("./.fixture/", import.meta.url));
await mkdir(local, { recursive: true });
for (const [name, url, expected] of files) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw Error(name + " HTTP " + res.status);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expected) throw Error(name + " unexpected SHA-256 " + actual);
  await writeFile(local + name, bytes);
  console.log("Verified", name, actual);
}
await writeFile(local + "package.json", '{"private":true,"type":"module"}\n');
await copyFile(new URL("check.mjs", import.meta.url), local + "check.mjs");
