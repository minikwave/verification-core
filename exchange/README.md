# Compare a tool without sharing an implementation

A reviewer issues 104 synthetic requests and retains the answers and the scoring software. A participant receives only the three files in send/. The participant can be on a different machine and use any language. No Node installation, package, TypeScript reference, example adapter or live credentials are needed. The reviewer uses Python 3.8+ and a trusted checkout of this repository. Run these commands from the repository root, using fresh paths.

## 1. Reviewer

```sh
python3 -I -B exchange/exchange.py issue round-01
```

Send only round-01/send/ to the developer. Keep round.txt, the matching checkout and your copy of send/ unchanged. Check the printed SHA-256 of requests.jsonl after transfer. Each issue uses a new nonce. Request IDs bind the nonce, rules, fixture revision, policy and capture. A previous round's responses will fail. The public fixture set is fixed. This arrangement separates the software and input files, but cannot prevent looking up public fixtures or establish who ran the tool.

## 2. Participant

Read [the wire contract](CONTRACT.md). For every request run your own tool and return only responses.jsonl. If your tool already consumes one capture JSON on standard input and returns one decision on standard output, an optional standard-library bridge can handle the files. Copy exchange/bridge.py from a trusted checkout, or implement the conversion yourself. No decisions are computed by the bridge. It sets VERIFICATION_CORE_CAPTURE_POLICY on each child process and resets the process for each case. Keep a single ledger throughout a multi-step input. Only run your own trusted executable in an environment without credentials. It inherits the environment.

```sh
python3 -I -B bridge.py requests.jsonl responses.jsonl -- ./my-verifier
```

Return the tool version and runtime separately. Do not send live receipts, secrets, executables or logs.

## 3. Reviewer

```sh
python3 -I -B exchange/exchange.py score round-01 responses.jsonl results-01
python3 -I -B conformance/post-capture-v1/review_pair.py results-01/receipt-only.json results-01/receipt-or-payment.json
```

The reviewer runs the local checker against returned data using a fixed local lookup command. The contributor cannot choose a command in a report. The scorer accepts one answer per request in any order and checks all 104 decisions before publishing a result. It rejects unknown keys, duplicate keys, wrong policies, incomplete sequences, malformed fields and stale rounds. A present but incorrect decision is a mismatch. Both policy reports are produced on mismatch.

| Exit | Meaning | Next step |
| --- | --- | --- |
| 0 | Both policies agree on every case and sequence step | Compare the two reports independently |
| 1 | One or more decisions differ | Find the printed request ID in requests.jsonl, replay that input and policy, then rescore the full responses in a fresh directory |
| 2 | Invalid exchange, incompatible version or execution error | Discard partial output and check the original round, shape and file paths |

The two policy reports and pair.json contain fixed fixture IDs and result codes. exchange.json records the file digests. Keep raw responses private. The pair checker establishes internal consistency only. Re-run scoring from the original response file before relying on a contribution. Report the tool revision, runtime, checkout revision, input hash, counts, and first differing synthetic ID. A second maintainer should issue a new round independently and compare the two policy summaries. Do not claim adoption or production payment safety based on these fixtures.

## Audit a saved result and compare independent rounds

Keep the original responses.jsonl bytes and the complete score folder. The standard-library audit runs locally without executing any adapter. It rechecks the original requests, all returned decisions, both policy reports, the summary and the receipt. It works with the original exchange v1 format. It reads raw responses in private and emits only digests, public fixture identifiers, positions and fixed difference categories.

```sh
python3 -I -B exchange/audit.py round-01 responses.jsonl results-01
python3 -I -B exchange/audit.py round-01 responses.jsonl results-01 --other round-02 other.jsonl results-02 --out review.json
```

Issue a fresh round for a second run. Keep both rounds on the same trusted kit revision. Resubmitting the same round under a different file name is rejected. Answer order may differ across runs. Each saved score must still match its own original response bytes. Do not edit, reformat or reorder a response file after scoring.

- Inspect **all_passed** for agreement with the published rules. **same_decisions** compares the two runs with each other, including cases where both fail. Equal totals alone cannot establish this.
- The **changed** list compares actual decisions across rounds. Each run also lists **mismatches** against its own expectations. Step numbers start at 1. **gate** means the continuation decision changed, **checks** means the diagnostic list changed (order ignored), **use** means the reuse classification changed. No contributor error text is echoed.
- Exit 0 means every decision passed. Exit 1 means the records are internally consistent but one or more decisions failed. Exit 2 means the audit could not be verified, the rounds were reused or the output path already existed. Never interpret an audit error as an empty difference.
- The files are unsigned. Protect the original submissions independently. Matching runs do not establish the identity of contributors, who ran a tool, or whether real payments settled.

## Railway test

The issuer stage contains the checker and fixtures. A fresh Ruby stage receives only the send/ files and test/participant.rb, a standard-library test client. It receives no answer files, policy overrides or verification-core runtime. A separate grading stage replays the data and forces the fallback policy for both profiles as a negative control. A second, separate Go client receives a fresh round and only the transport bridge. The audit compares the original reply files and detects a second-step divergence even when both totals and public case summaries agree. The regular package and reference tests run separately. This is a maintained interoperability test. Independent human verification remains open.
