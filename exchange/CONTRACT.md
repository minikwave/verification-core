# Post-capture v1 · participant instructions

Use your own implementation. All inputs are synthetic fixed-price USD captures. No service, credentials or payment is needed. Read requests.jsonl as UTF-8, one JSON object per line. Do not look up an answer by row number or ID. Process each row independently. Report any behavior your tool cannot express.

## Wire format

- Input has exactly id (opaque string), policy and input. The supplied policy is trusted test configuration. The input is a capture or an object with an ordered attempts array.
- Return one UTF-8 JSON line per request with exactly id and policy copied from the request, plus decision. Return 104 unique rows in any order. Do not add a header, debug fields or comments. Use a new responses.jsonl file, at most 512 KiB.
- A single decision has mayContinue (a JSON boolean) and failedChecks (an array of distinct strings in any order). Include every failing check. Allow only if the array is empty.
- A sequence decision has exactly attempts, an array of decisions in the same order as the request. Add use to each step decision. Never add use to a single decision.
- The two policies each cover 16 basic inputs, 16 transaction/currency inputs and 20 retry scenarios with 43 steps. Reset state for every row, including the other policy's copy. Keep state across steps of the same row.
- Either integrate this format into your tool or run a local conversion script. Read one row, send its input to your own verifier with the policy set separately, and pair the decision with that row's id and policy. The reviewer only needs responses.jsonl. Share the runtime and tool revision separately.

## Amount and identity

All amounts are canonical unsigned decimal integer strings in minor units. Compare as strings, including zero and values above 2^53. The trusted amount is expectedAmountMinor. A missing receipt fails receipt. An empty object counts as a receipt.

Look for receipt.amountMinor, then receipt.capturedAmountMinor. Only absent or null fields allow fallback. With receipt-or-payment only, use payment.amountMinor if both are unavailable, even if receipt itself is absent. With receipt-only, ignore payment amounts. An absent, invalid or mismatching selected amount fails amount. Never drop the receipt failure because payment matched.

When expectedTransactionId, a record transactionId or currency is present, or in a sequence, require a nonblank expectedTransactionId and exact case-sensitive transactionId on every supplied receipt and payment. Fail transactionId for any difference or missing ID. Fail currency if any supplied record lacks the exact currency USD. Check unused supplemental records too. The legacy unbound inputs skip these checks.

## Reuse and retries

Each step provides capture, operationId, nowMs and maxAgeMs. Invalid context (blank operation or invalid time/window) fails useContext. Valid milliseconds and durations are integers from zero to 9007199254740991 inclusive. A window of zero is valid. Require nonblank evidenceId on every record and unique IDs within the step, else fail evidenceId. Missing or invalid issuedAtMs fails issuedAtMs. With valid context, a future issue fails futureEvidence and age above the window fails staleEvidence. Check age again even on retries.

1. Run all field checks first. Any failure returns use = rejected without reserving anything.
2. If any ID already belongs to another operation, fail duplicateEvidence. If this operation already exists but has a different request, fail retryConflict. Neither failure changes prior state. Return use = rejected.
3. A request's identity includes policy, capture transaction, currency, amount fields and the ordered evidence IDs and issue times. The evaluation clock is excluded. Matching an existing operation gives use = retry. A new operation atomically reserves every supplied ID and gives use = first-use. Both pass. A retry reuses the existing outcome in a real system.

This exercise measures decisions on synthetic inputs. It cannot verify authorship, settlement, real retries or the implementation's durability.
