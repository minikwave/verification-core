# Determinism

The verifier reads no clock, network or randomness, and the vector generator
signs with RFC6979 and fixed inputs. This file records a check that outputs
are byte-identical across repeated runs and across Node.js major versions.

Reproduce locally (no hosted CI):

```sh
cd examples/lightning-receipt
npm ci
bash scripts/determinism.sh
```

The script downloads official Node.js tarballs from `nodejs.org/dist`, checks
them against `SHASUMS256.txt`, and prints the tables below. It exits non-zero
on any hash mismatch or test failure.

## What is compared

| Check | How | Expected |
|---|---|---|
| Vector generation | `npm run vectors` twice, then `node gen-vectors.mjs` on each Node.js version; sha256 of `vectors/bolt11.v0.json` | equal to the committed file every time |
| Check suite | `node --test --test-reporter=tap ./*.check.mjs` twice; `duration_ms` lines removed; sha256 | equal across the two runs |
| Verdicts | `node scripts/verdicts.mjs` (decision, reasons and details for all 55 vectors in `bolt11.v0.json`); sha256 | equal on every Node.js version |

The TAP output is only compared within one Node.js version, because the TAP
reporter's formatting can differ between versions. The verdict JSON is the
cross-version comparison.

## Results (2026-12-27)

Machine: Debian 13, Linux aarch64. Committed vector file sha256:
`f167d5ec36607780e9ac8b8e0de19d5ea1d1d1717aaa152ce8bb5e1a57255f48`.

Same-machine repeat (Node.js v22.24.0):

| Run | vectors sha256 | check suite (TAP, no durations) sha256 |
|---|---|---|
| 1 | `f167d5ec36607780e9ac8b8e0de19d5ea1d1d1717aaa152ce8bb5e1a57255f48` | `80bfc5b300589acb2ad201f852d0eb05a9da8e1e75715a2b90d6137cf409e219` |
| 2 | `f167d5ec36607780e9ac8b8e0de19d5ea1d1d1717aaa152ce8bb5e1a57255f48` | `80bfc5b300589acb2ad201f852d0eb05a9da8e1e75715a2b90d6137cf409e219` |

Node.js matrix (official `linux-arm64` tarballs):

| Node.js | tests | pass | fail | regenerated vectors sha256 | verdicts JSON sha256 |
|---|---|---|---|---|---|
| v20.20.2 | 73 | 73 | 0 | `f167d5ec36607780e9ac8b8e0de19d5ea1d1d1717aaa152ce8bb5e1a57255f48` | `bdd7242f22328b24cbfc3d872ed50b48a7a70b14a68d26862a83e334ac49e9d3` |
| v22.24.0 | 73 | 73 | 0 | `f167d5ec36607780e9ac8b8e0de19d5ea1d1d1717aaa152ce8bb5e1a57255f48` | `bdd7242f22328b24cbfc3d872ed50b48a7a70b14a68d26862a83e334ac49e9d3` |
| v24.24.0 | 73 | 73 | 0 | `f167d5ec36607780e9ac8b8e0de19d5ea1d1d1717aaa152ce8bb5e1a57255f48` | `bdd7242f22328b24cbfc3d872ed50b48a7a70b14a68d26862a83e334ac49e9d3` |

The 73 tests are the 63 in `unit.check.mjs` and `vectors.check.mjs` plus the
10 in `regtest.check.mjs` (9 regtest receipts and a file check).

The whole script was run twice and both runs printed byte-identical output.

## Limits

- **Only linux-arm64 was run.** The machine was aarch64, so the `linux-x64`
  tarballs could not execute there. The script picks `x64` on an x86_64
  machine (or set `NODE_ARCH`). An x64 run has not been recorded yet.
- One machine, one OS. macOS and Windows were not checked.
- The dependencies are pure JavaScript and pinned exactly in
  `package-lock.json`, so no native code differs between platforms. That is a
  reason to expect the same result on x64, not a proof of it.
