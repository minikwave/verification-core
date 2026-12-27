# Reason codes (v0, spike)

`verifyReceipt` returns `{ decision, reasons, details }`. Every code forces a
decision. The rule is: any FAIL code gives `FAIL`; otherwise any ABSTAIN code
gives `ABSTAIN`; otherwise `PASS`. INFO codes never change the decision.
`reasons` is de-duplicated and sorted (FAIL, then ABSTAIN, then INFO, then
alphabetical), so the output is byte-stable.

When the invoice cannot be parsed or fails a BOLT #11 reader rule, evaluation
stops there and only those codes are returned. The invoice-level rules are
`MALFORMED`, `FIELD_INVALID`, `UNKNOWN_REQUIRED_FEATURE` and `SIGNATURE_INVALID`.

| Code | Decision | Meaning |
|---|---|---|
| `MALFORMED` | FAIL | The input is not a decodable BOLT11 string. Causes: not a string, bad bech32 checksum, mixed case, missing separator, unknown currency prefix, bad amount or multiplier, sub-millisatoshi `p` amount, or too short to hold a timestamp and a signature. |
| `FIELD_INVALID` | FAIL | A BOLT #11 reader rule on tagged fields was broken. Causes: `p`/`h`/`s`/`n` has the wrong `data_length` (52/52/52/53), there is not exactly one `p` and one `s`, there is not exactly one of `d`/`h`, or `d` is not valid UTF-8. |
| `UNKNOWN_REQUIRED_FEATURE` | FAIL | The `9` field sets an even (required) feature bit this verifier does not know. Unknown odd bits are ignored, as the spec says. |
| `SIGNATURE_INVALID` | FAIL | No public key can be recovered from the signature, or, when an `n` field is present, the signature does not verify against `n` or is high-S. |
| `PREIMAGE_MALFORMED` | FAIL | The preimage is not exactly 32 bytes of hex. |
| `PREIMAGE_MISMATCH` | FAIL | `sha256(preimage) != payment_hash`. |
| `PAYEE_MISMATCH` | FAIL | The recovered (or `n`) payee pubkey is not `expect.payee`. |
| `NETWORK_MISMATCH` | FAIL | The invoice currency prefix (`bc`/`tb`/`tbs`/`bcrt`/`sb`) is not `expect.network`. |
| `AMOUNT_MISMATCH` | FAIL | The invoice amount is not exactly `expect.amountMsat`. |
| `EXPIRED` | FAIL | `nowSec > timestamp + expiry`. The default expiry is 3600 s when there is no `x` field. |
| `TIMESTAMP_IN_FUTURE` | FAIL | `nowSec < timestamp`: the claimed settle time is before the invoice was created. |
| `EXPECTATION_INVALID` | FAIL | The caller's input is malformed: `payee` is not 33-byte hex, `amountMsat` is not a non-negative integer, `network` is unknown, or `nowSec` is not a non-negative integer. |
| `PAYEE_NOT_PINNED` | ABSTAIN | No `expect.payee` was given. Anyone can make a fresh invoice and a matching preimage, so without a pinned payee a "valid" receipt proves nothing. |
| `AMOUNT_UNSPECIFIED` | ABSTAIN | The invoice has no amount and the caller gave no `expect.amountMsat`. The preimage does not reveal how much was paid. |
| `EXPIRY_UNCHECKED` | ABSTAIN | No `nowSec` was given, so the expiry window was not checked. The verifier never reads the clock itself. |
| `AMOUNT_FROM_CALLER` | INFO | The invoice has no amount, so the amount is taken from `expect.amountMsat`. The verifier did not check it cryptographically: the payer chose it, and the preimage does not prove it. |

Stability: codes may be added in later versions. A v0 code will not change
meaning, though it may be split into finer codes.
