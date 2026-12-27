# Lightning BOLT11 receipt verifier (spike, v0)

This example checks whether a BOLT11 invoice and a 32-byte preimage form a
valid receipt for an expected payee, amount, network and time window. It runs
fully offline: no node, no network calls, no clock reads, no randomness.

It is the days 1–6 spike: core function, reason codes, vectors, receipts
from a real regtest payment, and a determinism check. It lives
here as an example with its own `package.json`. It does not touch `src/`.

```js
import { verifyReceipt } from './verify.mjs';

verifyReceipt(invoice, preimageHex, {
  payee: '02…',          // 33-byte compressed node pubkey (hex). Strongly recommended.
  amountMsat: '1000000', // optional; required to PASS an amountless invoice
  network: 'regtest',    // optional: bitcoin | testnet | signet | regtest | simnet
}, nowSec);              // unix seconds the payment is claimed to have settled
// → { decision: 'PASS' | 'FAIL' | 'ABSTAIN', reasons: [...codes], details: {...} }
```

`checkInvoice(invoice, expect, nowSec)` runs the same checks without the preimage.

## Checks

1. **Decode** the invoice with `light-bolt11-decoder`. This checks the bech32
   checksum and case, the currency prefix, the amount and multiplier, and
   sub-millisatoshi precision.
2. **BOLT #11 reader rules** the decoder does not enforce:
   - fixed lengths for `p`, `h`, `s` and `n`
   - exactly one `p` and exactly one `s`
   - exactly one of `d` or `h`
   - `d` is valid UTF-8
   - no unknown even feature bits
3. **Signature**:
   - Without an `n` field, the payee pubkey is recovered from the signature.
     High-S signatures are accepted, as the spec requires.
   - With an `n` field, the signature is verified against `n`, and low-S is
     required.
4. **Preimage**: `sha256(preimage) == payment_hash`.
5. **Payee**: the recovered pubkey equals `expect.payee`. If no payee is given,
   the result is ABSTAIN, not PASS (see Limits).
6. **Amount**:
   - If the invoice has an amount, it must equal `expect.amountMsat` when one
     is given.
   - If the invoice has no amount, the result is ABSTAIN unless
     `expect.amountMsat` is given. Then it is PASS with the INFO code
     `AMOUNT_FROM_CALLER`.
7. **Expiry**: requires `timestamp <= nowSec <= timestamp + expiry`. The
   default expiry is 3600 s.
8. **Network**: the currency prefix must match `expect.network`.

The codes are listed in [REASON_CODES.md](./REASON_CODES.md).

## Limits

- **A preimage proves the invoice was paid. It does not prove who paid.** Anyone
  who has seen the preimage (the payee, any hop that settled, anyone they told)
  can present it.
- **Without a pinned payee, a receipt proves nothing.** Anyone can create a
  fresh invoice and a matching preimage with their own key. That is why a
  missing `expect.payee` gives `ABSTAIN` (`PAYEE_NOT_PINNED`).
- **For amountless invoices, the amount is not proven.** The payer chooses the
  amount, and the preimage does not reveal it.
- **`nowSec` is the caller's claim.** The verifier checks the claimed settle
  time against the invoice window. It cannot know when settlement really
  happened.
- **`h` (description hash) is not checked against a description.** The caller
  has to do that if it matters.
- **Not supported:** BOLT12 offers and invoices, keysend and AMP (which have no
  invoice), and route hints and fallback addresses (which are parsed but
  ignored).
- **No mainnet or testnet payment has been checked.** The real receipts are
  from a local regtest network (LND only, one implementation). Invoices from
  CLN, Eclair or LDK have not been tested.
- This is a spike. It has not been reviewed or audited. Do not use it to move
  money.

## Dependencies (pinned exactly)

| Package | Version | Why |
|---|---|---|
| `light-bolt11-decoder` | 3.2.0 | A small, widely used pure-JS BOLT11 decoder with one dependency (`@scure/base`). We use it only to decode. Signature checks and the strict reader rules are done here, so a decoder bug cannot turn into a false PASS. Its last release was in 2024. Cross-checking against all 31 BOLT #11 spec vectors mitigates that risk. |
| `@noble/secp256k1` | 3.3.0 | Audited, dependency-free secp256k1 with deterministic RFC6979 signing. We use it for public-key recovery, verification, and signing the synthetic vectors. |
| `@noble/hashes` | 2.5.1 | Audited, dependency-free SHA-256 and HMAC. |

We considered `bolt11` (bitcoinjs) and did not use it. It pulls in
`bitcoinjs-lib`, `bn.js`, `lodash` and a native `secp256k1`, which is a much
larger trust surface for a verifier. It was used once, outside this package, to
cross-check the synthetic vectors. It agreed on payee, amount and
signature-failure outcomes for every synthetic invoice it supports. It does not
know the signet prefix `tbs`.

## Vectors

`vectors/bolt11.v0.json` holds 55 vectors: 25 positive and 30 negative.

- **31 official BOLT #11 examples** (16 valid, 15 invalid). They are copied
  verbatim from [`bolt11/invoice-test.json`](https://github.com/lightning/bolts/blob/191462825ae341f0a27098765c075f01ca9bc6c2/bolt11/invoice-test.json)
  at commit `191462825ae3`. The examples are documented in
  [11-payment-encoding.md](https://github.com/lightning/bolts/blob/master/11-payment-encoding.md).
  - No preimages are published for them, so they run in invoice mode, pinned
    to the spec's example payee `03e7156a…dd9ad`.
  - A pinned copy is in `vectors/upstream/`.
  - Upstream invalid vector #30 (high-S with `n`) also has a duplicate `s`
    field, so it yields both `FIELD_INVALID` and `SIGNATURE_INVALID`.
- **24 synthetic receipts** with known preimages. Negatives cover:
  - wrong preimage
  - a flipped signature byte, both recovered and with an `n` field
  - expired
  - claimed settle time before the invoice timestamp
  - wrong network
  - amount mismatch
  - payee mismatch
  - malformed
  - amountless invoice without an expected amount
  - unpinned payee
  - malformed preimage
  - no clock
  - unknown even feature bit

  **The signing keys are throwaway test keys** derived as
  `sha256("verification-core/lightning-receipt SYNTHETIC TEST KEY A v0 - not a real node")`
  (and `… KEY B …`). They are not real nodes, control no funds, and are
  published on purpose.

Regenerate with `npm run vectors`. The output is byte-identical across runs
and across Node.js 20, 22 and 24 (see [DETERMINISM.md](./DETERMINISM.md)).
Expected outcomes are written by hand in `gen-vectors.mjs`, not computed by the
verifier.

### Regtest receipts

`vectors/regtest.v0.json` holds 9 receipts from a real payment flow: 3 positive
and 6 negative. They were captured once on a local regtest network:

- bitcoind v32.1.0 and two lnd v0.22.0-beta nodes (alice pays, bob issues),
  official release binaries, sha256 checked against the release manifests
- one 1,000,000 sat channel from alice to bob
- three invoices from `lncli addinvoice` on bob: 1000 sat, amountless (alice
  paid 2100 sat), and 500 sat with a description hash and `x=86400`
- each preimage from alice's `lncli payinvoice`, matched against bob's
  `lookupinvoice`; `nowSec` is bob's `settle_date`

Negatives reuse those real invoices: payer pubkey pinned as payee, another
invoice's preimage, one second past expiry, mainnet expected, amountless
without an amount, and amount mismatch. Expected outcomes are written by hand.

Regtest only: no mainnet or testnet, no real funds. The node keys were
throwaway regtest keys and those nodes no longer exist.
`scripts/regtest-capture.sh` repeats the capture. It creates new keys and
invoices, so it writes to a scratch directory and does not overwrite the
committed file.

## Run

```sh
cd examples/lightning-receipt
npm ci
npm test          # node --test ./*.check.mjs  (73 tests)
bash scripts/determinism.sh   # repeat-run and Node.js 20/22/24 matrix
node cli.mjs --invoice lnbcrt10u1… --preimage <64 hex> --payee 02… --amount-msat 1000000 --network regtest --now 1767225660
```

The CLI prints one JSON object. Exit codes: `0` PASS, `1` FAIL, `2` ABSTAIN,
`64` usage error.

Test files are named `*.check.mjs` on purpose. The repo-root `npm test`
(`node --test`) does not pick them up, so the root test run does not need this example's
dependencies.

## Not done yet (plan day 7)

- a determinism run on linux-x64 (only linux-arm64 was available; see
  DETERMINISM.md)
- regtest receipts from CLN or another implementation (LND only so far)
- a `v0.1.0-spike` tag
- a "review wanted" issue
