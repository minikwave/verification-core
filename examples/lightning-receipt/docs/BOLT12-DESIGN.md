# BOLT12 receipt verification: design memo (not implemented)

Status: design only. Nothing in this directory verifies BOLT12 yet. This memo
plans grant milestone M2. Every protocol fact below is taken from
[`12-offer-encoding.md`](https://github.com/lightning/bolts/blob/191462825ae341f0a27098765c075f01ca9bc6c2/12-offer-encoding.md)
in `lightning/bolts` at commit `191462825ae3` (the same commit the BOLT #11
vectors are pinned to). Section names in brackets refer to that file.

## 1. The three messages

| Message | HRP | TLV ranges (non-signature) | Who signs |
|---|---|---|---|
| `offer` | `lno` | offer fields 1–79 (spec uses 2–22) | not signed |
| `invoice_request` | `lnr` | 0 (`invreq_metadata`), offer fields copied, `invreq_*` 80–159 | `invreq_payer_id` (type 88) |
| `invoice` | none given in the spec text; sent as an onion message. The spec's payer-proof test vectors encode invoices as `lni1…` | everything from the invreq copied, `invoice_*` 160–239 | `invoice_node_id` (type 176) |
| `payer_proof` | `lnp` | invoice fields minus `invreq_metadata`, plus `proof_*` 1001–1005 | `invoice_node_id` (copied `signature`) and `invreq_payer_id` (`proof_signature`, type 241) |

Encoding [Encoding]: HRP, `1`, then bech32-style data of the TLVs with no
checksum; all-lowercase or all-uppercase; `+` followed by optional whitespace
between bech32 characters is removed by readers.

Invoice fields a receipt verifier cares about [Invoices]:

| Type | Field | Use in a receipt |
|---|---|---|
| 22 | `offer_issuer_id` | expected payee when present |
| 80 | `invreq_chain` | network (bitcoin if absent) |
| 82 | `invreq_amount` | if present, `invoice_amount` MUST equal it |
| 88 | `invreq_payer_id` | the payer's (transient) key |
| 89 | `invreq_payer_note` | free UTF-8 text from the payer; not proof of anything |
| 164 | `invoice_created_at` | start of validity window |
| 166 | `invoice_relative_expiry` | window length; **default 7200 s** (BOLT11 default is 3600 s) |
| 168 | `invoice_payment_hash` | `sha256(preimage)` target |
| 170 | `invoice_amount` | msat; required |
| 174 | `invoice_features` | unknown even bits => reject; must be minimally encoded |
| 176 | `invoice_node_id` | key the invoice signature is checked against |
| 240 | `signature` | BIP-340 Schnorr |

A reader MUST reject an invoice missing `invoice_amount`, `invoice_created_at`,
`invoice_payment_hash` or `invoice_node_id`.

## 2. Signatures [Signature Calculation]

- BIP-340 Schnorr, tagged: H(tag,msg) = SHA256(SHA256(tag) || SHA256(tag) || msg).
- Signature TLVs are types 240–1000. Tag = `"lightning" || messagename || fieldname`,
  e.g. `lightninginvoicesignature`, `lightninginvoice_requestsignature`.
- `msg` is a Merkle root over all non-signature TLVs, in ascending type order.
  Each TLV contributes a leaf H("LnLeaf", tlv) paired with a nonce leaf
  H("LnNonce" || first-tlv, type), where first-tlv is the numerically-first TLV
  (`invreq_metadata`, type 0, for invreq/invoice). Inner nodes are
  H("LnBranch", lesser || greater). With a non-power-of-2 leaf count the tree
  is deeper on the lowest-order leaves.
- Rule for the verifier: the invoice signature is checked against
  `invoice_node_id`. If `offer_issuer_id` is present, `invoice_node_id` MUST equal
  it. If only `offer_paths` is present, `invoice_node_id` is the final blinded
  node id the request was sent to, which an offline verifier cannot know.

## 3. What a BOLT12 receipt can and cannot prove

Receipt = signed invoice + preimage.

Can prove (given correct checks):
- `invoice_node_id` signed an invoice committing to this `invoice_payment_hash`,
  `invoice_amount`, chain, created_at/expiry, and the copied offer and invreq
  fields (including `invreq_payer_id` and any `invreq_payer_note`).
- Someone revealed the preimage of that payment hash, which normally happens
  only on settlement.
- If `offer_issuer_id` is pinned by the caller (from an offer it trusts), that the
  invoice came from that offer's issuer.

Cannot prove:
- Who paid. The spec says so directly [Payment Proofs and Payer Proofs]: a
  preimage shows an invoice was paid, "not who paid it"; once revealed, anyone
  can claim they paid.
- That the caller's offer was the one honoured, when the offer has only
  `offer_paths` and no `offer_issuer_id` (the blinded node id is not checkable
  offline) → ABSTAIN unless the caller pins the expected node id.
- A fiat amount. `offer_amount` may be in `offer_currency` (ISO 4217); only
  `invoice_amount` in msat is checkable. Currency conversion is out of scope.
- That the invoice arrived over the right path (`reply_path`, `invreq_paths`,
  blinded paths). Those reader rules are transport rules; an offline verifier
  reports them as not checked.
- When settlement happened. As in BOLT11, `nowSec` is the caller's claim.

**Payer proofs (`lnp`) [Payer Proofs]** narrow the "who paid" gap: they carry
`proof_preimage`, selectively disclosed invoice fields with
`proof_omitted_tlvs` / `proof_missing_hashes` / `proof_leaf_hashes` to rebuild
the Merkle root, the original invoice `signature`, and a `proof_signature` by
`invreq_payer_id`. They show that the holder of the invoice-request key has the
preimage of an invoice the payee signed. They still do not show whose funds
moved, and they are only as linked to a person as the transient
`invreq_payer_id` is. `invreq_metadata` MUST NOT be included (it is the hashing
nonce). Optional `proof_note` supports challenge–response.

## 4. Proposed API (same decision model as BOLT11: PASS / FAIL / ABSTAIN)

```js
verifyBolt12Receipt(invoice /* lni… string or TLV bytes */, preimageHex, {
  payee,          // expected invoice_node_id (33-byte hex); or
  offerIssuerId,  // from a trusted offer; invoice_node_id must equal it
  invoiceRequest, // optional lnr…: fields 0–159 and 1e9–2999999999 must match exactly
  amountMsat,     // optional exact match against invoice_amount
  network,        // bitcoin | testnet | signet | regtest
  payerId,        // optional: expected invreq_payer_id
}, nowSec)

verifyPayerProof(proof /* lnp… */, { payee, offerIssuerId, payerId, amountMsat, network, note }, nowSec)
// → { decision, reasons, details } with sorted, de-duplicated reason codes
```

Proposed reason codes (new ones marked *; existing BOLT11 codes keep their meaning):

| Code | Decision | When |
|---|---|---|
| `MALFORMED` | FAIL | bad bech32-style string, mixed case, bad TLV encoding |
| `TLV_ORDER_INVALID`* | FAIL | TLVs not strictly ascending, or fields outside the allowed ranges |
| `FIELD_MISSING`* | FAIL | `invoice_amount` / `invoice_created_at` / `invoice_payment_hash` / `invoice_node_id` absent |
| `UNKNOWN_REQUIRED_FEATURE` | FAIL | unknown even bit in `invoice_features`, or not minimally encoded |
| `SIGNATURE_INVALID` | FAIL | BIP-340 signature over the Merkle root does not verify against `invoice_node_id` |
| `ISSUER_MISMATCH`* | FAIL | `offer_issuer_id` present and `invoice_node_id` differs |
| `INVREQ_MISMATCH`* | FAIL | caller gave the invreq and mirrored fields differ, or `invoice_amount != invreq_amount` |
| `PREIMAGE_MALFORMED` / `PREIMAGE_MISMATCH` | FAIL | as BOLT11 |
| `PAYEE_MISMATCH` / `NETWORK_MISMATCH` / `AMOUNT_MISMATCH` | FAIL | as BOLT11 (network from `invreq_chain`) |
| `EXPIRED` / `TIMESTAMP_IN_FUTURE` | FAIL | window = `invoice_created_at` + (`invoice_relative_expiry` or 7200) |
| `PROOF_STRUCTURE_INVALID`* | FAIL | payer proof: any `proof_omitted_tlvs` / leaf / missing-hash rule in [Payer Proofs] Requirements |
| `PROOF_SIGNATURE_INVALID`* | FAIL | payer proof: `proof_signature` invalid for `invreq_payer_id` |
| `PAYEE_NOT_PINNED` | ABSTAIN | neither `payee` nor `offerIssuerId` given, or offer is path-only |
| `PAYER_NOT_PINNED`* | ABSTAIN | `verifyPayerProof` without an expected `payerId` |
| `EXPIRY_UNCHECKED` | ABSTAIN | no `nowSec` |
| `FIAT_AMOUNT_UNCHECKED`* | INFO | offer priced in `offer_currency`; only msat was checked |
| `TRANSPORT_UNCHECKED`* | INFO | path / reply_path rules are not checkable offline |

Every new code is a proposal; final names land in `REASON_CODES.md` with M2.

## 5. Test vector sources

All from `lightning/bolts` @ `191462825ae3`, to be copied verbatim with a
pinned copy in `vectors/upstream/`, like the BOLT #11 set:

| File | Contents (counted from the file) | Use |
|---|---|---|
| `bolt12/signature-test.json` | 4 cases: 3 Merkle-tree cases (leaves, nonce leaves, branches, root) and 1 signed `invoice_request` with `signature_tag`, H(tag,merkle) and `signature` | Merkle root and BIP-340 tag unit tests |
| `bolt12/offers-test.json` | 53 `lno` offers: 20 valid, 33 invalid | TLV decoding and range rules |
| `bolt12/format-string-test.json` | 12 cases for `+`/whitespace and case handling | string decoding |
| `bolt12/payer-proof-test.json` | 5 valid (`full_disclosure`, `minimal_disclosure`, `with_note`, `left_subtree_omitted`, `empty_proof_omitted_tlvs_explicit`) and 23 invalid payer proofs (each named by `reason`, e.g. `wrong_proof_preimage`, `wrong_invoice_signature`, `contains_invreq_metadata`), with the test keys | payer-proof verifier; the embedded `lni1…` invoices also give signed invoice vectors |

The spec does not ship standalone signed-invoice-plus-preimage receipt
vectors. Those will come from (a) the invoices inside `payer-proof-test.json`,
(b) synthetic invoices signed with published throwaway keys, and (c) regtest
BOLT12 payments from an implementation that supports offers. The current
regtest set is LND only; BOLT12 support in the chosen implementation must be
checked before capture.

## 6. Open questions for reviewers

- Should a receipt for a path-only offer ever PASS, given the caller can pin
  the node id out of band?
- Is accepting a bare invoice (no invreq given) acceptable for a receipt, given
  the spec says raw invoices are "generally not supported"?
- Library choice for BIP-340 and TLV parsing (candidate: `@noble/secp256k1`
  schnorr, already pinned; TLV parsing written here against the spec vectors).
