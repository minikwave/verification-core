import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decideCapture } from "../examples/post-capture.mjs";

const suite = JSON.parse(readFileSync(new URL("../conformance/post-capture-v1/cases.json", import.meta.url), "utf8"));
for (const { id, input, expected } of suite.cases) {
  test(`post-capture-v1: ${id}`, () => {
    assert.deepEqual(decideCapture(input, suite.currency), expected);
  });
}
