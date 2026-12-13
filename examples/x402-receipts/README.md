# What does a successful HTTP response prove?

Reproduce both wrapper positions of [x402receipts](https://github.com/x402receipts/x402receipts) without a wallet. This independent consumer example runs the real `withRegister` implementation. All purchase requests and uploads in the example go through injected in-memory transports. No payment is attempted.

## Reproduce

Use Node 22.14.0 or Node 24.22.3 and npm. From this example directory, run the first command online. It downloads the three public inputs below, compares fixed SHA-256 digests before saving them and copies the test into an isolated directory. All following commands run offline.

```sh
node prepare.mjs
cd .fixture
npm install --offline --ignore-scripts --no-audit --no-fund ./core.tgz ./sdk.tgz
node check.mjs npm
node --experimental-strip-types check.mjs source
```

- [Verification Core v0.1.0](https://github.com/minikwave/verification-core/releases/tag/v0.1.0), installed archive
- [x402receipts-sdk 1.0.0](https://www.npmjs.com/package/x402receipts-sdk/v/1.0.0), installed archive
- [SDK source snapshot](https://github.com/x402receipts/x402receipts/blob/0dbd9eb3d86c3966e538ed6db4c2305d56ed821a/sdk/index.ts), unchanged TypeScript file

Each command prints JSON with 60 checks, 4 synthetic uploads and zero calls to global fetch. A failed assertion exits nonzero. The code exercises the same 30 assertions per policy. Multiple runtimes and SDK builds repeat those tests.

## Observed boundary

| Observed by the SDK | Independently matched settlement | Receipt-only | Receipt or payment |
| --- | --- | --- | --- |
| 402 quote followed by delivery | Yes | First use | First use |
| Only paid response and delivery | Yes | Missing amount | First use |
| Quote and delivery | Missing or conflicting | Reject | Reject |
| Fresh SDK UUID, same operation and evidence | Yes | Retry | Retry |
| Fresh SDK UUID, different operation on same transfer | Yes | Reject | Reject |

The last two rows use complete quotes. A strict rejection in the second row leaves the ledger untouched. Diagnostic names include adapter checks and core checks. Only a first use can start new work.

## What to change before using this pattern

The SDK's observed price comes from the challenge. The fixture checks it against a separate trusted settlement before letting the amount participate in either policy. The SDK is a recorder. This example does not authenticate a settlement, validate a chain, or verify signatures. A host must establish finality and bind the authorized order to the transaction, both parties, network, asset, resource and exact amount. This fixture uses a synthetic token and one transfer per transaction. Real multi-transfer transactions require a stable transfer identifier. Never treat an upload UUID as proof of a new transfer.

A process-local ledger demonstrates decisions only. Persist claims and results together for a service. Treat a retry as a lookup of an earlier result. Never replay a charge from this example.

These checks were run by Verification Core maintainers. No upstream adoption or endorsement is implied.
