// Three-state capture decision: PASS / BLOCK / REVIEW.
//
// This is an additive entry point (`@minikwave/verification-core/verdict`).
// It returns the same `mayContinue`, `failedChecks` and `use` as the v1
// `decideCapture` for every v1 input, and adds:
//   - `verdict`: PASS, BLOCK (evidence contradicts the request) or REVIEW
//     (evidence is missing or could not be established; hold and re-evaluate),
//   - `evaluatedAtMs` / `maxAgeMs`: the policy clock that was used, so a
//     decision can be recomputed later,
//   - optional `expectedDestinationRef` binding (failedChecks "destination"),
//   - optional evidence `revokedAtMs` (failedChecks "revoked").
// The v1 module (src/index.js, src/capture-use.js) is untouched so the pinned
// v0.1.0/v0.2.0 replay record stays byte-identical.
import { verifyOutcome } from "./index.js";
import { checkCaptureUse } from "./capture-use.js";

const POLICIES = new Set(["receipt-or-payment", "receipt-only"]);
// Use-layer failures that contradict the request or the ledger. Every other
// use-layer failure (missing context, stale or missing issue time, missing
// evidence ID, ledger error) means the evidence could not be established.
const USE_BLOCKS = new Set(["futureEvidence", "duplicateEvidence", "retryConflict"]);

const nonempty = v => typeof v === "string" && v.trim().length > 0;
const own = (o, k) => o !== null && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, k);
const milliseconds = v => Number.isSafeInteger(v) && v >= 0;
const validAmount = v => typeof v?.amountMinor === "string" && /^(0|[1-9]\d*)$/.test(v.amountMinor)
  && typeof v.currency === "string" && /^[A-Z]{3,12}$/.test(v.currency);

// Every supplied record: a conflicting value is false (BLOCK), an absent
// value is undefined (REVIEW), all present and equal is true.
function fieldCheck(items, key, expected) {
  if (!nonempty(expected)) return undefined;
  if (items.some(item => item?.[key] != null && item[key] !== expected)) return false;
  return items.length > 0 && items.every(item => item?.[key] != null) ? true : undefined;
}

export function decideCapture(input, currency, policy = "receipt-or-payment", context) {
  if (!POLICIES.has(policy)) throw new RangeError("Expected receipt-or-payment or receipt-only");
  const { expectedAmountMinor, expectedTransactionId, receipt, payment } = input;
  if (!validAmount({ amountMinor: expectedAmountMinor, currency })) {
    throw new TypeError("Expected amount must be a canonical integer string and currency");
  }
  const amount = receipt?.amountMinor ?? receipt?.capturedAmountMinor
    ?? (policy === "receipt-or-payment" ? payment?.amountMinor : undefined);
  const records = [receipt, payment].filter(record => record != null);
  const checkUse = context !== undefined || records.some(record => own(record, "evidenceId") || own(record, "issuedAtMs"));
  const bindsDestination = own(input, "expectedDestinationRef");

  // true = PASS, false = FAIL (BLOCK), undefined = UNKNOWN (REVIEW).
  // Which checks are non-PASS is identical to v1, so failedChecks and
  // mayContinue are unchanged; only the BLOCK/REVIEW split is new.
  const checks = [
    { id: "receipt", validate: ({ evidence }) => evidence.receipt == null ? undefined
      : typeof evidence.receipt === "object" && !Array.isArray(evidence.receipt) },
    { id: "amount", validate: ({ evidence }) => evidence.amount == null ? undefined
      : evidence.amount === expectedAmountMinor },
  ];
  if (checkUse || own(input, "expectedTransactionId") || records.some(record => own(record, "transactionId") || own(record, "currency"))) {
    checks.push(
      { id: "transactionId", validate: ({ evidence: { records: items } }) =>
        items.length === 0 && nonempty(expectedTransactionId) ? true : fieldCheck(items, "transactionId", expectedTransactionId) },
      { id: "currency", validate: ({ evidence: { records: items } }) =>
        items.length === 0 ? true : fieldCheck(items, "currency", currency) },
    );
  }
  if (bindsDestination) {
    // Approved payout destination from trusted approval state. A key present
    // with no value means the approval did not bind a destination: REVIEW.
    checks.push({ id: "destination", validate: ({ evidence: { records: items } }) =>
      fieldCheck(items, "destinationRef", input.expectedDestinationRef) });
  }
  if (records.some(record => record.revokedAtMs != null)) {
    checks.push({ id: "revoked", validate: ({ evidence: { records: items } }) => {
      const nowMs = context?.nowMs;
      const times = items.map(item => item.revokedAtMs).filter(time => time != null);
      if (!milliseconds(nowMs)) return undefined;
      if (times.some(time => milliseconds(time) && time <= nowMs)) return false;
      return times.every(milliseconds) ? true : undefined;
    } });
  }

  const outcome = verifyOutcome({
    execution: { status: "succeeded", output: { ok: true } },
    profile: { id: "post-capture", version: "1", checks },
    evidence: { receipt, amount, records },
  });
  const failedChecks = outcome.checks.filter(check => check.status !== "PASS").map(check => check.id).sort();
  const clock = {};
  if (milliseconds(context?.nowMs)) clock.evaluatedAtMs = context.nowMs;
  if (milliseconds(context?.nowMs) && milliseconds(context?.maxAgeMs)) clock.maxAgeMs = context.maxAgeMs;
  if (!checkUse) return { mayContinue: outcome.mayContinue, failedChecks, verdict: outcome.status, ...clock };

  // Bind the approved destination into the retry identity without changing
  // the v1 fingerprint when no destination is bound.
  let useContext = context;
  if (bindsDestination && typeof context?.ledger?.claim === "function") {
    const ledger = context.ledger;
    useContext = { ...context, ledger: { claim: request => ledger.claim({ ...request,
      fingerprint: JSON.stringify([request.fingerprint, ["destination", input.expectedDestinationRef ?? null]]) }) } };
  }
  const used = checkCaptureUse(input, currency, policy, records, useContext, [...failedChecks]);
  const useFailures = used.failedChecks.filter(id => !failedChecks.includes(id));
  const verdict = used.mayContinue ? "PASS"
    : outcome.status === "BLOCK" || useFailures.some(id => USE_BLOCKS.has(id)) ? "BLOCK" : "REVIEW";
  return { ...used, verdict, ...clock };
}

export { createCaptureLedger } from "./capture-use.js";
