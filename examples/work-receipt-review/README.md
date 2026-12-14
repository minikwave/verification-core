# Paid report delivery review

A seller reports a successful payment. The response containing a purchased report never reaches the buyer. Should the job be marked complete or paid again?

Run this example to inspect three separate decisions about the payment, the delivered work and the later settlement record. The decision engine comes from the [verification-core v0.1.0 release](https://github.com/minikwave/verification-core/releases/tag/v0.1.0). The [x402 SDK](https://github.com/x402-foundation/x402) encodes and decodes real v2 HTTP header formats. All merchant records, accounts, addresses and transactions in the tests are synthetic.

## Reproduce

Use Node 22.14+ or Node 24 and npm in this extracted directory with its own package.json. Installation downloads the locked public release and SDK dependencies. Tests and the demo run offline.

```sh
npm ci --prefix . --ignore-scripts --no-audit --no-fund
node --test review.cases.mjs signed.cases.mjs walkthrough.cases.mjs
node demo.mjs
node walkthrough.mjs
```

Expect 87 tests, 60 for normalized evidence, 23 for the signed receipt profile and four for the reports. The walkthrough returns 11 scenarios under both policies. In the first four scenarios a synthetic seller signs a JWS. The remaining seven use normalized ledger records with explicit amounts. The lost, restored and reused cases share a ledger per policy. The demo prints 16 deterministic observations across both policies. Compare with [results.json](./results.json). [Read the code for generating the synthetic signatures](./merchant.mjs). Test-only Ed25519 keys are created in memory and discarded at process exit.

| Observation | Decision | What to check next |
| --- | --- | --- |
| Receipt amount omitted | CHECK_PAYMENT under receipt-only | Ask for amount evidence required by this policy. |
| Amount omitted, transaction and independent record agree | MATCHED under receipt-or-payment when other checks pass | Record the source used to fill the gap. |
| Signed receipt omits the transaction | CHECK_PAYMENT under both | Obtain a trusted association before using this profile. |
| Payment confirmed, result missing or rejected | RECOVER_DELIVERY | Locate the original result under the same request. Investigate conflicts before reuse. |
| Work accepted, proof missing or payout disputed | CHECK_SETTLEMENT | Check the batch and settlement history. |
| Same request, previously claimed payment and matching work | REUSE_RESULT | Return the verified result without another charge. |
| Different request reuses payment | CHECK_PAYMENT | Investigate duplicate evidence. |

## What the example trusts

- [review.mjs](./review.mjs) accepts a trusted order and observations from separate readers. It restricts x402 to a single exact EVM offer with canonical lower-case addresses. In this example an independent payment record is mandatory under both policies. A quote never supplies a paid amount.
- [signed.mjs](./signed.mjs) adds a narrow [offer-receipt](https://github.com/x402-foundation/x402/blob/main/specs/extensions/extension-offer-and-receipt.md) JWS check. It pins a public key, key ID and service URL. It rejects unsupported formats and fields. The standard v1 receipt omits price and permits omission of the transaction. This profile requires a signed transaction to connect it to a separate internal receipt. The request ID, asset, recipient and ledger receipt ID must come from trusted local records. There is no DID resolution or EIP-712 support.
- The work reader supplies an independently trusted acceptance decision and expected digest. Hash agreement alone cannot establish quality. A payment signature does not establish that the buyer received the bytes.
- The settlement example models [PayChain's receipt lifecycle](https://paychain-labs.payprotocol.io/blog/paychain-0-to-1-2). It separates the transfer hash from a batch anchor. Inclusion, dispute and payout flags are **simulated inputs**. This example does not implement PayChain APIs, verify Merkle proofs, or demonstrate live settlement.
- The in-memory capture ledger demonstrates reuse rules within one process. Durable recovery, concurrent workers, key rotation, production identity checks, and independent chain verification need separate implementations. Examples do not authorize new charges, refunds, escrow release or external submissions. Never pass untrusted JSON as an authenticated ledger.
