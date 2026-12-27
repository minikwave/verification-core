// Read-only Lido stake / withdrawal receipt verifier built on verification-core.
// Input: a claim a staking front-end (for example Nexton) wants to show the user,
// plus chain evidence recorded by capture.mjs. Output: PASS | BLOCK | REVIEW.
//   PASS   - every required fact is established by chain evidence: show the claim.
//   BLOCK  - evidence contradicts the claim (or the proof was already used): never show it.
//   REVIEW - evidence does not yet establish the claim (missing, too shallow, unfinalized): show "pending".
// The verifier never signs, sends, or holds keys.
import { decideCapture, createCaptureLedger } from "../../src/index.js";
import { CHAIN_ID, STETH, WITHDRAWAL_QUEUE, TOPIC, word, toAddr, toUint } from "./lido.mjs";

export { createCaptureLedger };
// Lido docs: stETH balances are computed from shares, so a transfer of X stETH may
// move X-1 or X-2 wei ("1-2 wei corner case"). Shares are integers and must match exactly.
// https://docs.lido.fi/guides/lido-tokens-integration-guide/#1-2-wei-corner-case
export const STETH_ROUNDING_WEI = 2n;
const SHARES = "STETHSHARE";   // currency label for stETH shares (wei-scale integer)
const ETHWEI = "ETHWEI";

const lc = v => (typeof v === "string" ? v.toLowerCase() : v);
const uint = v => typeof v === "string" && /^(0|[1-9][0-9]*)$/.test(v);
const hash32 = v => typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v);
const addr = v => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v);

function topicAddr(t) { return toAddr(t); }
function logsOf(receipt, address, topic0) {
  return receipt.logs.filter(l => l.address === address && l.topics[0] === topic0);
}
function evidenceId(receipt, log) {
  return `${CHAIN_ID}:${log.address}:${receipt.transactionHash}:${log.logIndex}`;
}

function verdict(pre, decision) {
  const block = pre.filter(r => r.kind === "BLOCK").map(r => r.id);
  const review = pre.filter(r => r.kind === "REVIEW").map(r => r.id);
  const core = decision ? decision.failedChecks : [];
  const status = block.length || (decision && !decision.mayContinue) ? "BLOCK"
    : review.length ? "REVIEW" : "PASS";
  return { status, mayShow: status === "PASS", reasons: [...block, ...review, ...core].sort(),
    use: decision?.use ?? null };
}

function depth(evidence, receipt, minConfirmations) {
  const confirmations = evidence.head.number - receipt.blockNumber + 1;
  return confirmations >= minConfirmations ? null : { kind: "REVIEW", id: "confirmations" };
}

function contextFor(evidence, receipt, opts) {
  return { operationId: opts.operationId, nowMs: evidence.head.timestamp * 1000,
    maxAgeMs: opts.maxAgeMs ?? 365 * 24 * 3600 * 1000, ledger: opts.ledger };
}

// Reserve the proof only when nothing else is wrong; otherwise check binding without using it.
function decide(pre, input, unit, record, ctx) {
  if (pre.length) {
    const { evidenceId: _e, issuedAtMs: _i, ...bindingOnly } = record;
    return { ...decideCapture({ ...input, receipt: bindingOnly }, unit, "receipt-only"), use: "not-reserved" };
  }
  return decideCapture({ ...input, receipt: record }, unit, "receipt-only", ctx);
}

function inputShape(claim, fields) {
  return claim && typeof claim === "object" && fields.every(([k, ok]) => ok(claim[k]));
}

/**
 * claim: { user, ethWei, txHash, expectedShares, expectedStethWei }
 * evidence: a capture.mjs fixture; opts: { operationId, ledger, minConfirmations }
 */
export function verifyStake(claim, evidence, opts) {
  if (!inputShape(claim, [["user", addr], ["ethWei", uint], ["txHash", hash32], ["expectedShares", uint], ["expectedStethWei", uint]]))
    return verdict([{ kind: "BLOCK", id: "claimShape" }]);
  if (evidence?.chainId !== CHAIN_ID) return verdict([{ kind: "BLOCK", id: "chainId" }]);
  const receipt = evidence.receipts?.[lc(claim.txHash)];
  if (!receipt) return verdict([{ kind: "REVIEW", id: "receiptMissing" }]);
  if (receipt.status !== 1) return verdict([{ kind: "BLOCK", id: "reverted" }]);
  const pre = [];
  const user = lc(claim.user);
  const submitted = logsOf(receipt, STETH, TOPIC.Submitted);
  const mints = logsOf(receipt, STETH, TOPIC.TransferShares).filter(l => topicAddr(l.topics[1]) === "0x" + "0".repeat(40));
  const transfers = logsOf(receipt, STETH, TOPIC.Transfer).filter(l => topicAddr(l.topics[1]) === "0x" + "0".repeat(40));
  if (submitted.length !== 1 || mints.length !== 1 || transfers.length !== 1)
    return verdict([{ kind: "BLOCK", id: "notALidoSubmit" }]);
  const [s, m, t] = [submitted[0], mints[0], transfers[0]];
  if (toUint(word(s.data, 0)) !== claim.ethWei) pre.push({ kind: "BLOCK", id: "ethAmount" });
  if (topicAddr(m.topics[2]) !== user || topicAddr(t.topics[2]) !== user) pre.push({ kind: "BLOCK", id: "recipient" });
  const minted = BigInt(toUint(word(t.data, 0)));
  const shown = BigInt(claim.expectedStethWei);
  const diff = minted > shown ? minted - shown : shown - minted;
  if (diff > STETH_ROUNDING_WEI) pre.push({ kind: "BLOCK", id: "stethRounding" });
  const d = depth(evidence, receipt, opts.minConfirmations ?? 1); if (d) pre.push(d);

  // Shares are the exact accounting unit: verification-core binds tx, amount, unit and one-time use.
  const record = { evidenceId: evidenceId(receipt, m), issuedAtMs: receipt.blockTimestamp * 1000,
    amountMinor: toUint(word(m.data, 0)), transactionId: receipt.transactionHash, currency: SHARES };
  const decision = decide(pre, { expectedAmountMinor: claim.expectedShares, expectedTransactionId: lc(claim.txHash) },
    SHARES, record, contextFor(evidence, receipt, opts));
  return verdict(pre, decision);
}

/**
 * Withdrawal claim the front-end wants to show as "withdrawn".
 * claim: { user, requestId, claimTxHash?, expectedEthWei }
 */
export function verifyWithdrawal(claim, evidence, opts) {
  if (!inputShape(claim, [["user", addr], ["requestId", uint], ["expectedEthWei", uint]]) ||
      (claim.claimTxHash !== undefined && !hash32(claim.claimTxHash)))
    return verdict([{ kind: "BLOCK", id: "claimShape" }]);
  if (evidence?.chainId !== CHAIN_ID) return verdict([{ kind: "BLOCK", id: "chainId" }]);
  const status = evidence.withdrawalStatus?.find(r => r.requestId === claim.requestId);
  if (!status) return verdict([{ kind: "REVIEW", id: "statusMissing" }]);
  if (status.owner !== lc(claim.user) && !status.isClaimed) return verdict([{ kind: "BLOCK", id: "owner" }]);
  if (!status.isFinalized) return verdict([{ kind: "REVIEW", id: "unfinalized" }]);
  if (!status.isClaimed || !claim.claimTxHash) return verdict([{ kind: "REVIEW", id: "notClaimedYet" }]);
  const receipt = evidence.receipts?.[lc(claim.claimTxHash)];
  if (!receipt) return verdict([{ kind: "REVIEW", id: "receiptMissing" }]);
  if (receipt.status !== 1) return verdict([{ kind: "BLOCK", id: "reverted" }]);
  const pre = [];
  const claimed = logsOf(receipt, WITHDRAWAL_QUEUE, TOPIC.WithdrawalClaimed)
    .filter(l => toUint(l.topics[1]) === claim.requestId);
  if (claimed.length !== 1) return verdict([{ kind: "BLOCK", id: "noClaimEvent" }]);
  const log = claimed[0];
  if (topicAddr(log.topics[2]) !== lc(claim.user)) pre.push({ kind: "BLOCK", id: "owner" });
  if (topicAddr(log.topics[3]) !== lc(claim.user)) pre.push({ kind: "BLOCK", id: "recipient" });
  const d = depth(evidence, receipt, opts.minConfirmations ?? 1); if (d) pre.push(d);
  // The evidence ID is the request itself, so one Lido withdrawal can back exactly one
  // "withdrawn" entry in the front-end's ledger, whatever transaction is presented.
  const record = { evidenceId: `${CHAIN_ID}:${WITHDRAWAL_QUEUE}:withdrawal:${claim.requestId}`,
    issuedAtMs: receipt.blockTimestamp * 1000, amountMinor: toUint(word(log.data, 0)),
    transactionId: receipt.transactionHash, currency: ETHWEI };
  const decision = decide(pre, { expectedAmountMinor: claim.expectedEthWei, expectedTransactionId: lc(claim.claimTxHash) },
    ETHWEI, record, contextFor(evidence, receipt, opts));
  return verdict(pre, decision);
}

/** A request that exists but is not finalized: confirms "requested", never "withdrawn". */
export function verifyWithdrawalRequest(claim, evidence) {
  if (!inputShape(claim, [["user", addr], ["requestId", uint], ["txHash", hash32], ["amountOfStETH", uint]]))
    return verdict([{ kind: "BLOCK", id: "claimShape" }]);
  const receipt = evidence.receipts?.[lc(claim.txHash)];
  if (!receipt) return verdict([{ kind: "REVIEW", id: "receiptMissing" }]);
  if (receipt.status !== 1) return verdict([{ kind: "BLOCK", id: "reverted" }]);
  const req = logsOf(receipt, WITHDRAWAL_QUEUE, TOPIC.WithdrawalRequested).filter(l => toUint(l.topics[1]) === claim.requestId);
  if (req.length !== 1) return verdict([{ kind: "BLOCK", id: "noRequestEvent" }]);
  const pre = [];
  if (topicAddr(req[0].topics[3]) !== lc(claim.user)) pre.push({ kind: "BLOCK", id: "owner" });
  if (toUint(word(req[0].data, 0)) !== claim.amountOfStETH) pre.push({ kind: "BLOCK", id: "amount" });
  return verdict(pre);
}
