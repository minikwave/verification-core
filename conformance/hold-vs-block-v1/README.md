# hold-vs-block-v1

Synthetic cases for the three-state capture verdict exported from
`@minikwave/verification-core/verdict`.

- **NTI uibc-eight (8 cases).** The eight receipts in Neutral Trust
  Infrastructure `interop/uibc-eight` at commit `0735296`. NTI receipts carry
  no amount, so every case uses the same synthetic amount, transaction and
  currency; only the evidence layer varies. The adapter maps NTI's own verifier
  output onto the record it hands to `decideCapture`:
  - PASS with signer identity `established` → the authenticated record.
  - PASS with identity `not_established` (no pinned key) or INCONCLUSIVE →
    `receipt: null`. The evidence could not be established, so the verdict is
    **REVIEW** (hold), matching NTI's HOLD gate.
  - FAIL → `receipt: false`, an explicit refusal. The verdict is **BLOCK**,
    matching NTI's REFUSE gate.
  Expected: 8/8 verdicts equal NTI's gate (ACCEPT→PASS, HOLD→REVIEW, REFUSE→BLOCK).
- **payout-destination-change-v1 (D1–D5).** An approval binds a payout
  destination; the destination changes before or after approval. Built from
  the OpenID AIIM discussion of invoice/bank-account change.

verification-core does not verify signatures or keys. Only pass records that
the caller verified against a pinned key.
