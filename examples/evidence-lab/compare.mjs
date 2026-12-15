// Consumer of in-memory results from a trusted, pinned lab run. No report upload.
import {verifyOutcome} from "@minikwave/verification-core";

const required = ["payment-verified", "settlement-boundary", "http-response-received", "http-status", "output-schema"];

export function compare(report, expected) {
  const statuses = new Map();
  const claims = report?.claims;
  if (!Array.isArray(claims) || !expected?.planDigest || !expected?.bundleDigest ||
      report?.inputs?.planDigest !== expected.planDigest ||
      report?.inputs?.bundleDigest !== expected.bundleDigest ||
      report?.subject?.interactionId !== expected.interactionId ||
      report?.specVersion !== "apel.verification-report/0.1" ||
      report?.economicAction !== "NOT_EVALUATED" ||
      report?.disclaimerCode !== "EVIDENCE_ANALYSIS_ONLY") throw Error("Unexpected report boundary");
  for (const claim of claims) {
    if (typeof claim?.id !== "string" || statuses.has(claim.id) ||
        !["PROVEN", "NOT_PROVEN", "UNKNOWN"].includes(claim.status)) throw Error("Unexpected claim");
    statuses.set(claim.id, claim.status);
  }
  for (const id of ["obligation-fulfilled", "onchain-settlement", "response-bound-to-payment"]) {
    if (statuses.get(id) !== "UNKNOWN") throw Error("Unexpected stronger claim");
  }
  const result = verifyOutcome({
    execution: {status:"succeeded",output:{analyzed:true}},
    profile: {id:"apel.synchronous.observations", version:"1", checks:required.map(id => ({
      id, validate: () => {
        const status = statuses.get(id);
        return status === "PROVEN" ? true : status === "NOT_PROVEN" ? false : null;
      }
    }))}
  });
  const ids = status => result.checks.filter(c => c.status === status).map(c => c.id);
  return {observations:result.status, missing:ids("UNKNOWN"), failed:ids("FAIL"),
    economicAction:"NOT_EVALUATED", canCharge:false, canReleaseEscrow:false, canMarkComplete:false};
}
