# External adapter contract

An adapter implements [the existing wire contract](CONTRACT.md). A package version identifies a distribution. A profile version identifies the descriptor format. The protocol identifies the rules, policy vocabulary and attempt ordering. All three are independent.

## First integration

Run the following commands from a reviewed checkout with Python 3.8+ in an isolated directory. Choose a new name for each output. The reviewer issues requests and scores responses. The participant needs only the three files in `round/send`. It may run its own JSONL program directly. The optional bridge launches a trusted local command with the inherited environment and expects one JSON result per invocation.

```sh
python3 -I -B exchange/adapter.py init adapter.json my-tool 1.0.0
python3 -I -B exchange/adapter.py check adapter.json
python3 -I -B exchange/adapter.py issue adapter.json round
python3 -I -B exchange/bridge.py round/send/requests.jsonl answers.jsonl -- ./my-verifier
python3 -I -B exchange/adapter.py score adapter.json round answers.jsonl result
python3 -I -B exchange/adapter.py audit adapter.json round answers.jsonl result
```

Replace the executable with your own command. For a synthetic wiring test only, use `node examples/post-capture.mjs`. Keep money as decimal integer strings. Select the policy from `VERIFICATION_CORE_CAPTURE_POLICY` in bridge mode. Start a fresh ledger per request, retain it for all attempts within that request, and return ordered reasons even when the final action is blocked.

## Compatibility and upgrade rules

- The descriptor has exactly four fields. Name and revision are non-secret ASCII identifiers. The reviewer stores its canonical SHA-256 alongside the private nonce. A changed revision requires a fresh round. The descriptor cannot select an executable.
- The v1 reviewer requires a complete post-capture/v1 declaration, both policies in published order, JSONL, per-request state and the current suite fingerprint. It tolerates extra protocol offers in the same descriptor format. Duplicate versions, incompatible settings and v2-only declarations stop before any round is created.
- SHA-256 of the fixed all-zero probe binds the fixture revision, checker, wire contract, policies and input bytes. Actual rounds always have fresh nonces. Review any pin change. Keep v1 immutable and add a new protocol when observable behavior changes.
- v0.1.0 and v0.2.0 publish the same 52 × 2 replay bytes. The single-file command first appeared in 0.2.0. The adapter script belongs to this source checkout. This test makes no compatibility promise for unrelated APIs, databases or authorization.
- Exit 0 on score means all decisions matched. Exit 1 produces mismatch reports. Exit 2 indicates an invalid exchange. Read `result/adapter.json` only after successful scoring. It binds the declaration, round request hash, response hash and paired reports. Recompute with the original files. Neither this file nor the declared name authenticates a participant.

Run `python3 -I -B test/adapter_profile.py node examples/post-capture.mjs` and `node --test test/release-contract.test.mjs` before contributing. The Railway suite runs the same handshake against an independently built Go command. Use synthetic inputs only.

## 한국어 요약

프로필을 만들고 검사한 뒤 회차를 발급합니다. 외부 팀은 `send` 폴더만 받아 자체 도구로 처리합니다. 운영 자료와 실행 파일은 회신하지 않습니다. 응답이 맞아도 실행자 신원·실거래·외부 채택은 확인되지 않습니다. 도구 버전이나 지원하는 규격이 바뀌면 새 회차로 대조하세요.

## Recheck an archived run

Keep the original profile, issued round, exact response bytes and complete result folder. Run the audit command above from a trusted checkout. It does not run the adapter or update any record. It checks all 104 decisions, the policy summaries and the exact generated adapter receipt, including its revision, suite and non-execution flags. Exit 0 means the evidence matches and every case passed. Exit 1 means a consistent record of one or more mismatches. Exit 2 signals incomplete, incompatible or altered evidence. A clean result is reproducibility evidence only. Someone with write access to every file could regenerate a new set. Preserve the round and adapter digest independently if you need provenance.

원본 프로필·회차·응답·결과 폴더를 보관하고 같은 위치에서 audit을 실행하세요. 0은 전체 일치, 1은 실제 불일치가 기록과 일치, 2는 근거 누락 또는 검증 실패입니다. 실행자의 신원이나 외부 채택을 증명하지 않습니다.

## Windows checkouts

The contract, checker and JSON inputs are pinned to LF in Git. If a pre-existing checkout converted these files to CRLF, preserve your work and run the commands from a fresh clone. The v1 profile intentionally rejects regenerated fingerprints. Do not disable the digest check.

## Check a candidate revision against a baseline

Keep a separate profile and issue a fresh round for each revision. Score both normally, then run from the repository root.

```sh
python -I -B exchange/adapter.py compare \
  v1/profile.json v1/round v1/replies.jsonl v1/result \
  v2/profile.json v2/round v2/replies.jsonl v2/result
```

The reviewer independently replays both audits from their original exchange bytes. The adapter name and suite must match, revisions and issued rounds must differ. The JSON keys `regressions`, `fixed` and `remaining` list cases by policy, profile and case ID. Remaining means both decisions failed the contract, even if the failing fields differ. Exit 0 means the candidate matched all 104 decisions. Exit 1 includes persisting failures. Exit 2 means the comparison is invalid and emits no comparison JSON. Compare consumes no adapter command and writes no results. A profile digest links artifacts, it does not attest who ran the adapter or which build produced the replies. Keep deployment and maintainer evidence separately.

## Open the 104 decisions in Receipt Lab

Use a trusted checkout. After scoring, keep the original round, replies and result folder. These commands create new files. They refuse existing destinations.

```sh
python3 -I -B exchange/adapter.py matrix profile.json round responses.jsonl result tool.json
node scripts/railway-proof.mjs matrix reference.json
```

The first command re-audits the original exchange without running the adapter. Exit 0 indicates all cases matched. Exit 1 still exports a valid report of a mismatch. Exit 2 means the exchange or destination failed validation. The second command exports the built-in reference. Compare the printed MATRIX_SHA256 value with the template log. Open either file in the [Receipt Lab comparison page](https://receipt-lab-production.up.railway.app/compare.html). It recalculates all 150 attempts in your browser without sending the file.

The decision-matrix-v1 envelope contains data and the lowercase SHA-256 of its compact, sorted-key JSON. Encode the envelope as compact sorted-key UTF-8 JSON followed by one LF. The 52 rows are sorted by public case ID. Each contains the ID and two ordered attempt lists, receipt-only first. Each attempt contains a Boolean gate, a sorted list of failed check codes, and a use outcome or null. The exporter replaces unrecognized diagnostic labels with `other`. The suite digest is pinned to the v1 contract. Changing an answer changes the checksum. A checksum establishes content equality only. Preserve external provenance separately.

The matrix contains synthetic decisions. It omits operator identity, tool name, input values, private error messages and round identifiers. A replay cannot authorize a payment or establish external adoption.
