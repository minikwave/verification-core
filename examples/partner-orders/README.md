# Independent order readback

Compare a merchant or buyer register with observed results. The runner accepts no endpoint, wallet, token or write permission. It reads two local JSON files. The CLI prints only row numbers, environment, decision and fixed reason codes. Never commit real exports. Keep them outside the repository and build context.

## Add to a test suite

Use Node 22.14+ or 24. In this directory run:

```sh
npm ci --prefix . --ignore-scripts --no-audit --no-fund
npm test --prefix .
node check.mjs /private/orders.json /private/reads.json
```

Only installation downloads the SHA-512 pinned public v0.1.0 tarball. The checker itself runs offline. The smoke command creates and removes synthetic files. It does not read partner orders. Add the last command to your existing integration runner after exporting fresh data. Keep the exit code. Never pipe through a command that masks failure. From JS import `checkOrders(register, exportFile)` from `./check.mjs` and assert the expected status, row count and reason codes. For negative tests deliberately assert REVIEW or BLOCK. A successful test of an expected rejection is different from an accepted order.

## Two independent sources

Use a closed set of fixed-price, single-delivery orders on one network, one job, execution, receipt and transaction per order. Split payouts, batched transfers across orders and multiple deliveries require a different profile. The first file is a trusted snapshot from your own order log and independently accepted artifact manifest. Never construct it from the second file. Use consistent pseudonyms in both files. Omit customer data. Example register:

```json
{"schema":"orders/v1","environment":"test","orders":[{
  "orderId":"o-1","intentId":"i-1","jobId":"j-1","executionId":"e-1","receiptId":"r-1",
  "chainId":"42472","txHash":"0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "amountMinor":"1250","currency":"USD","deliverableSha256":"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"
}]}
```

The second file uses `{"schema":"reads/v1","reads":[...]}`. Each read carries the same field names from independent source records plus:

- `environment` is `test` or `live`, matching the register. Never relabel a synthetic response.
- `observedAtMs` is the upstream read time in Unix milliseconds. Do not set it to replay time. Reads older than five minutes or from the future cannot pass.
- `references` is PASS, REVIEW or BLOCK from an authenticated upstream reference check. This adapter does not verify signatures. Reject untrusted inputs before mapping them.
- Take the amount from the authenticated payment record as a positive integer string in minor units and the currency as an uppercase identifier. A fee hint is insufficient. Use the source EVM transaction hash, never the batch anchor. Compute the SHA-256 of the received file independently. Leave unavailable fields out rather than copying expectations into the read.

Exit 0 means agreement on all checked fields. Exit 2 means missing or stale evidence. Exit 3 means a conflict, duplicate or unexpected order. Exit 1 means input error. Any nonzero exit should stop a positive test. Limits are 1,000 rows and 4 MiB per file. The same-file check cannot prove the organizational independence of two exports. JSON keys must be unique. Row numbers are 1-based in register order. Preserve that mapping privately.

The runner has no durable claim ledger. A repeat check re-evaluates inputs, it cannot detect use outside the supplied batch. This check is advisory. Never map it directly to charge, retry, refund, delivery approval or escrow movement. Unresolved records require a human review within the existing deadline.
