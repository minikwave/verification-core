# Verify one Receipt Lab decision locally

Open [Receipt Lab](https://receipt-lab-production.up.railway.app/#case=bound-fallback) and select a public example. After the checks finish, save its case file. From a trusted current checkout or portable folder run the following with Node 22.14+ or 24. Pass a path to the original download. Reformatting or changing line endings will invalidate it.

```sh
node scripts/check-case.mjs /path/to/receipt-case.json
node scripts/check-case.mjs --json /path/to/receipt-case.json
```

Exit 0 and `SYNTHETIC_CASE_MATCH` mean the case ID, input hash and complete ordered decisions agree with this copy of the verifier. Exit 1 leaves the result unconfirmed. Compare the release and fixture versions before investigating policy differences. Never use a match to authorize a payment or report independent adoption. Anyone can create an identical file.

## Install the release offline

Download the archive and sample files from [v0.2.0](https://github.com/minikwave/verification-core/releases/tag/v0.2.0). Check their SHA-256 digests and follow the release commands in an empty folder. An exit code of zero with `matched: true` confirms the comparison. Use the replay report from the same release.

## Build a local candidate

The original v0.1.0 release archive predates this command. Use a reviewed checkout for this example. Run the first command at its root. Use a new sibling directory for the consumer so the check cannot resolve code from the source tree.

```sh
npm pack --ignore-scripts
mkdir ../case-consumer
cd ../case-consumer
npm install --prefix . --offline --ignore-scripts --no-audit --no-fund ../verification-core/minikwave-verification-core-0.2.0.tgz
node node_modules/@minikwave/verification-core/scripts/check-case.mjs node_modules/@minikwave/verification-core/examples/receipt-case.json
```

Adjust the sibling path if the source directory has a different name. The new package also provides the local `verification-case` executable. Run `./node_modules/.bin/verification-case --json /path/to/receipt-case.json` on POSIX or `.\node_modules\.bin\verification-case.cmd --json .\receipt-case.json` in PowerShell. These commands use the local installation. No npm registry lookup or publishing is involved.

## Use in CI or a local script

Read the process exit code and the `matched` field. The JSON schema is `verification-core/case-check-v1`. Success includes the verified public case ID and both ordered lists of attempts. Preserve every retry and failure. A matched report can contain rejected attempts. A retry reuses an existing result. Failure omits the ID, filename and decisions. Both results set `canExecute` and `externalAdoption` to false.

```js
import { readFileSync } from "node:fs";
import { checkCase } from "@minikwave/verification-core/case";

// Use the original bytes of a small local synthetic export.
const id = checkCase(readFileSync("./receipt-case.json"));
console.log("Reproduced", id);
```

`checkCase` accepts a Buffer or Uint8Array and throws when the bytes are unconfirmed. Use `caseLine(id)` from the same import to generate the canonical UTF-8 text for a known fixture. Generating and checking your own example is a self-test.

## 한국어

[GitHub v0.2.0](https://github.com/minikwave/verification-core/releases/tag/v0.2.0)에서 패키지와 예제 파일을 받으세요. PowerShell에서 `Get-FileHash -Algorithm SHA256 .\*.tgz, .\*.json` 결과를 `SHA256SUMS.txt`와 대조한 뒤 릴리스의 설치 명령을 실행합니다. `replay.json`은 같은 버전의 패키지와 함께 사용하세요.

현재 소스의 루트에서 `node scripts/check-case.mjs examples/receipt-case.json`을 실행하면 두 정책을 비교할 수 있습니다. 웹에서 받은 파일은 원본 그대로 경로를 지정하세요. 파일이 일치해도 영수증의 금액이 빠지면 첫 정책은 중단하며, 독립 결제 기록으로 보완할 수 있는 두 번째 정책은 계속 진행할 수 있습니다. 종료 코드 0은 합성 사례를 재현했다는 뜻입니다. 실제 결제나 업무 실행을 승인하지 않습니다. 1은 확인 실패입니다. 고객 자료와 실제 결제 내역은 입력하지 마세요.

## Format for other tools

Use compact UTF-8 JSON with a single trailing LF, no BOM and at most 16 KiB. The canonical key order is the order in [caseLine](../scripts/check-case.mjs). Use the public case's input object in its published key order, encode it with JSON.stringify without a newline, and take its lowercase SHA-256. Supply both policy names in receipt-only, receipt-or-payment order. Keep every attempt, including retries, with the ordered failed checks and the use classification when present. Do not attach questions, keys, account identity or real receipts. Duplicate keys and extra fields are rejected.

The checker recomputes all fixtures and compares a single selected case. It does not verify a model's ranking, the identity of the caller or the origin of a file. Use [the exchange protocol](https://github.com/minikwave/verification-core/blob/main/exchange/CONTRACT.md) for a separate adapter trial.
