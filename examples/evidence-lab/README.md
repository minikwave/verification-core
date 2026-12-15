# What remains after a paid response is lost?

This local interoperability experiment runs [Agent Payment Evidence Lab](https://github.com/miguel-herrero-systems/agent-payment-evidence-lab/tree/7f744c2f7824b140b3bcfc14b26e2026505a7f7c) on its own synthetic synchronous example. It drops one observation at a time and feeds the newly computed report into Verification Core. The two projects remain independent.

| Observation removed | Local observation check | Why |
| --- | --- | --- |
| None | PASS | The five selected observations are available. |
| HTTP response capture | REVIEW | Receipt of a response, its status and its output schema cannot be established. |
| Payment verification | REVIEW | A captured successful response does not establish payment verification. |

## Reproduce

Use a trusted checkout of each repository and Node 22.14 or newer. The following commands start in the root of Verification Core and create a **new sibling folder**. Inspect third-party code before running it. Use LF checkouts to reproduce upstream's exact Markdown reports on Windows.

```sh
git -c core.autocrlf=false clone https://github.com/miguel-herrero-systems/agent-payment-evidence-lab.git ../agent-payment-evidence-lab
git -C ../agent-payment-evidence-lab -c core.autocrlf=false checkout 7f744c2f7824b140b3bcfc14b26e2026505a7f7c
npm ci --prefix ../agent-payment-evidence-lab --ignore-scripts --no-audit --no-fund
npm run build --prefix ../agent-payment-evidence-lab
node --test test/evidence-lab.test.mjs
node examples/evidence-lab/run.mjs --trusted-lab ../agent-payment-evidence-lab
```

The first two steps and npm installation use the network. The example then imports executable JavaScript from the specified lab's dist folder. Only use a reviewed build. Do not expose that path as a service input. The two pinned JSON files are read from the lab checkout, and no fixture or runtime dependency is added to the Verification Core package.

## Scope

The lab validates the plan and evidence bundle and produces claims in memory. This example checks its input commitments, interaction ID, unique claims and scope before mapping technical observations into a deterministic profile. A negative observation blocks this check. An absent or unknown one requires review. This is not an authenticator for uploaded reports. The recording facilitator and HTTP capture adapter are local test doubles.

Even the complete control leaves commercial fulfilment, response-to-payment binding and on-chain settlement unknown. Every result keeps charging, escrow release and marking work complete disabled. The example is a downstream compatibility test. It does not imply adoption or endorsement by the lab.
