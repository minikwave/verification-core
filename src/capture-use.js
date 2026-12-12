// One ledger per trusted evidence namespace. Index both directions so that
// an operation cannot change its request and a proof cannot change its owner.
export function createCaptureLedger() {
  const owners = new Map();
  const requests = new Map();
  return {
    claim({ operationId, evidenceIds, fingerprint }) {
      if (evidenceIds.some(id => owners.has(id) && owners.get(id) !== operationId)) {
        return "duplicateEvidence";
      }
      if (requests.has(operationId)) {
        return requests.get(operationId) === fingerprint ? "retry" : "retryConflict";
      }
      // Check every record before making any reservations.
      requests.set(operationId, fingerprint);
      for (const id of evidenceIds) owners.set(id, operationId);
      return "first-use";
    },
  };
}

function milliseconds(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function reject(failedChecks) {
  return { mayContinue: false, failedChecks: failedChecks.sort(), use: "rejected" };
}

export function checkCaptureUse(input, currency, policy, records, context, failedChecks) {
  const evidenceIds = records.map(record => record.evidenceId);
  if (evidenceIds.some(id => typeof id !== "string" || !id.trim()) || new Set(evidenceIds).size !== evidenceIds.length) {
    failedChecks.push("evidenceId");
  }
  if (typeof context?.operationId !== "string" || !context.operationId.trim()
      || !milliseconds(context.nowMs) || !milliseconds(context.maxAgeMs)
      || typeof context.ledger?.claim !== "function") {
    return reject([...failedChecks, "useContext"]);
  }

  const { nowMs, maxAgeMs, operationId, ledger } = context;
  const issued = records.map(record => record.issuedAtMs);
  if (issued.some(time => !milliseconds(time))) failedChecks.push("issuedAtMs");
  if (issued.some(time => milliseconds(time) && time > nowMs)) failedChecks.push("futureEvidence");
  if (issued.some(time => milliseconds(time) && nowMs - time > maxAgeMs)) failedChecks.push("staleEvidence");
  if (failedChecks.length) return reject(failedChecks);

  // The order is receipt then optional payment. A later evaluation time is
  // intentionally excluded from the identity of a retry.
  const fingerprint = JSON.stringify([
    input.expectedTransactionId, currency, input.expectedAmountMinor, policy,
    records.map(record => [record.evidenceId, record.issuedAtMs]),
    input.receipt?.amountMinor ?? null, input.receipt?.capturedAmountMinor ?? null,
    policy === "receipt-or-payment" ? input.payment?.amountMinor ?? null : null,
  ]);
  let use;
  try {
    const binding = { transactionId: input.expectedTransactionId, amountMinor: input.expectedAmountMinor, currency };
    use = ledger.claim({ operationId, evidenceIds, fingerprint, binding });
  } catch {
    return reject(["ledger"]);
  }
  switch (use) {
    case "first-use":
    case "retry":
      return { mayContinue: true, failedChecks: [], use };
    case "duplicateEvidence":
    case "retryConflict":
      return reject([use]);
    default:
      return reject(["ledger"]);
  }
}
