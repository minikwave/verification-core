# Verify one Receipt Lab decision locally

Open [Receipt Lab](https://receipt-lab-production.up.railway.app/) and select a public example. After the checks finish, save its case file. From a trusted current checkout or portable folder run the following with Node 22.14+ or 24.

```sh
node scripts/check-case.mjs /path/to/receipt-case.json
```

Exit 0 and `SYNTHETIC_CASE_MATCH` mean the case ID, input hash and complete ordered decisions agree with this copy of the verifier. Exit 1 leaves the result unconfirmed. Compare the release and fixture versions before investigating policy differences. Never use a match to authorize a payment or report independent adoption. Anyone can create an identical file.

## Format for other tools

Use compact UTF-8 JSON with a single trailing LF, no BOM and at most 16 KiB. The canonical key order is the order in [caseLine](../scripts/check-case.mjs). Use the public case's input object in its published key order, encode it with JSON.stringify without a newline, and take its lowercase SHA-256. Supply both policy names in receipt-only, receipt-or-payment order. Keep every attempt, including retries, with the ordered failed checks and the use classification when present. Do not attach questions, keys, account identity or real receipts. Duplicate keys and extra fields are rejected.

The checker recomputes all fixtures and compares a single selected case. It does not verify a model's ranking, the identity of the caller or the origin of a file. Use [the exchange protocol](../exchange/CONTRACT.md) for a separate adapter trial.
