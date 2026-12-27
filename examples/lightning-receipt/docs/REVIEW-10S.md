# Review in 10 seconds

For a reviewer who wants to see the BOLT11 receipt verifier run before reading
any code. Offline, no node, no network calls after `npm ci`.

## Run

```sh
git clone -b examples/lightning-receipt https://github.com/minikwave/verification-core.git
cd verification-core/examples/lightning-receipt
npm ci        # 3 pinned deps: light-bolt11-decoder 3.2.0, @noble/secp256k1 3.3.0, @noble/hashes 2.5.1
npm test      # node --test ./*.check.mjs  -> 73 tests, 73 pass
```

Node.js >= 20.19. The test run itself takes about 2 seconds; `npm ci` depends on
your network. Same code as tag `lightning-receipt-v0.1.0-spike`
(draft PR #57).

## One receipt (a real regtest LND payment, vector `rt-pos-01`)

```sh
node cli.mjs \
  --invoice lnbcrt10u1p4npcqlpp5n5eet8kas78r7etgd34e5n765cexrrv26w5nfvxq8c0tx0enemnsdp8wfjkwar9wd6zqun9vdjkjur5yqcnqvpsypekzaqcqzzsxqrrsssp53a5xl8d6k08cshmr2h86zf26euyl4c4wzkfclk8y3jzu3ftz5zgq9qxpqysgq059ztun0jdxg6a874umpaa6md8wduavqf9zua8cf6r0mvggadms8rtffrs0fhre0h3pv6xu05kkwsrs5y8dy7k94u0ls0a3uv7vxu9qqq352gv \
  --preimage b6cb6832ac85af344e8f79b0e89ed5f9406a244db3ce27c787597a81dcd6380f \
  --payee 03db6329d99d4b28361a9a4e81ffed3d8df294acfb796622545aaba808023d25d1 \
  --amount-msat 1000000 --network regtest --now 1798365215
```

Expected output (exit code `0`):

```json
{
  "decision": "PASS",
  "reasons": [],
  "details": {
    "network": "regtest",
    "networkPrefix": "bcrt",
    "amountMsat": "1000000",
    "timestamp": 1798365215,
    "expirySec": 3600,
    "paymentHash": "9d33959edd878e3f65686c6b9a4fdaa632618d8ad3a934b0c03e1eb33f33cee7",
    "payee": "03db6329d99d4b28361a9a4e81ffed3d8df294acfb796622545aaba808023d25d1",
    "payeeSource": "recovered"
  }
}
```

Drop `--payee` and the same receipt gives `"decision": "ABSTAIN"`,
`"reasons": ["PAYEE_NOT_PINNED"]`, exit code `2`. That is on purpose: anyone
can mint a fresh invoice and matching preimage with their own key, so an
unpinned receipt proves nothing.

Exit codes: `0` PASS, `1` FAIL, `2` ABSTAIN, `64` usage error.

## What to look at (in this order)

1. `verify.mjs` (~300 lines): the whole verifier. Signature recovery vs `n`
   field (low-S required with `n`), the BOLT #11 reader rules the decoder does
   not enforce, and how reason codes fold into one decision.
2. `REASON_CODES.md`: every code and the decision it forces (FAIL > ABSTAIN > INFO).
3. `vectors/bolt11.v0.json`: 55 vectors. 31 copied verbatim from
   `lightning/bolts` `bolt11/invoice-test.json` @ `191462825ae3`, plus 24
   synthetic receipts with published throwaway keys. Expected outcomes are
   hand-written in `gen-vectors.mjs`, not computed by the verifier.
4. `vectors/regtest.v0.json`: 9 receipts from real payments (bitcoind v32.1.0,
   two lnd v0.22.0-beta nodes): 3 PASS + 6 negatives built from the same
   real invoices.
5. `DETERMINISM.md`: verdicts byte-identical across repeated runs and Node.js
   20/22/24 (linux-arm64 only so far).
6. README "Limits": what a BOLT11 receipt does not prove.

## What we would most like a reviewer to challenge

- Any input where the verifier says PASS and you think it should not.
- The choice to return ABSTAIN (not PASS) when no payee is pinned or an
  amountless invoice has no expected amount.
- Use of `light-bolt11-decoder` for decoding only, with signature and strict
  field checks done in `verify.mjs`.

Comments: issue #58 (review wanted) or PR #57. Not audited; do not use it to move money.
