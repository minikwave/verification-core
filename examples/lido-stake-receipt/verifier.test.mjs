import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verifyStake, verifyWithdrawal, verifyWithdrawalRequest, createCaptureLedger } from "./verifier.mjs";

const load = name => JSON.parse(readFileSync(new URL("./fixtures/" + name, import.meta.url)));
const fork = load("fork-stake-and-request.json");      // anvil fork of mainnet @ 26721656
const mainnet = load("mainnet-claimed.json");          // public mainnet RPC, claim at block 26717868

const USER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const STAKE_TX = "0xa9b122bfc53681db1b590bfe2c5030f1239e04778cbe0a64f33f098696cbcf1e";
const REQUEST_TX = "0xb24085e131b983d7faf6e5d7f3958a3332c3c15c94d4cedf158871545d4965ba";
const stake = { user: USER, ethWei: "1000000000000000000", txHash: STAKE_TX,
  expectedShares: "797999737086354679", expectedStethWei: "999999999999999999" };
const CLAIMER = "0x88019550f0bc2b3636ead6ba2d26d77d2453e4bb";
const claimed = { user: CLAIMER, requestId: "142737", expectedEthWei: "680000000000000000",
  claimTxHash: "0x4b7d6f58eb44463d016fa7b28ccb83c6cf2b91bf0bcf5c763476aab6c211b2ef" };
const opts = (operationId, ledger = createCaptureLedger()) => ({ operationId, ledger });

test("1. correct stake: Submitted + TransferShares bind user, ETH and shares -> PASS", () => {
  const r = verifyStake(stake, fork, opts("nexton:stake:1"));
  assert.equal(r.status, "PASS"); assert.equal(r.use, "first-use");
});

test("2a. stETH shown as the full 1 ETH is inside the 1-2 wei rounding boundary -> PASS", () => {
  // Chain minted 999999999999999999 stETH wei for 1 ETH (1 wei rounding, real fork evidence).
  assert.equal(verifyStake({ ...stake, expectedStethWei: "1000000000000000000" }, fork, opts("a")).status, "PASS");
  assert.equal(verifyStake({ ...stake, expectedStethWei: "1000000000000000001" }, fork, opts("b")).status, "PASS");
});

test("2b. stETH shown 3 wei away from the minted amount is past the boundary -> BLOCK", () => {
  const r = verifyStake({ ...stake, expectedStethWei: "1000000000000000002" }, fork, opts("c"));
  assert.equal(r.status, "BLOCK"); assert.deepEqual(r.reasons, ["stethRounding"]);
});

test("2c. shares are exact: expected shares off by 1 -> BLOCK", () => {
  const r = verifyStake({ ...stake, expectedShares: "797999737086354680" }, fork, opts("d"));
  assert.equal(r.status, "BLOCK"); assert.deepEqual(r.reasons, ["amount"]);
});

test("3. wrong recipient: the shares went to another address -> BLOCK", () => {
  const r = verifyStake({ ...stake, user: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" }, fork, opts("e"));
  assert.equal(r.status, "BLOCK"); assert.deepEqual(r.reasons, ["recipient"]);
});

test("4. one claimed withdrawal backs one 'withdrawn' entry; a second claim on it -> BLOCK", () => {
  const ledger = createCaptureLedger();
  const first = verifyWithdrawal(claimed, mainnet, opts("nexton:withdraw:A", ledger));
  assert.equal(first.status, "PASS"); assert.equal(first.use, "first-use");
  const retry = verifyWithdrawal(claimed, mainnet, opts("nexton:withdraw:A", ledger));
  assert.equal(retry.status, "PASS"); assert.equal(retry.use, "retry");
  const reuse = verifyWithdrawal(claimed, mainnet, opts("nexton:withdraw:B", ledger));
  assert.equal(reuse.status, "BLOCK"); assert.deepEqual(reuse.reasons, ["duplicateEvidence"]);
});

test("5. unfinalized withdrawal: request is real, 'withdrawn' is not established -> REVIEW", () => {
  const req = { user: USER, requestId: "145312", txHash: REQUEST_TX, amountOfStETH: "500000000000000000" };
  assert.equal(verifyWithdrawalRequest(req, fork).status, "PASS");
  const r = verifyWithdrawal({ user: USER, requestId: "145312", expectedEthWei: "500000000000000000" }, fork, opts("f"));
  assert.equal(r.status, "REVIEW"); assert.deepEqual(r.reasons, ["unfinalized"]);
});

test("fail-closed edges: missing receipt -> REVIEW, wrong chain / bad amount / wrong receiver -> BLOCK", () => {
  assert.equal(verifyStake({ ...stake, txHash: "0x" + "1".repeat(64) }, fork, opts("g")).status, "REVIEW");
  assert.equal(verifyStake(stake, { ...fork, chainId: 5 }, opts("h")).status, "BLOCK");
  assert.equal(verifyStake({ ...stake, ethWei: "2000000000000000000" }, fork, opts("i")).status, "BLOCK");
  assert.equal(verifyWithdrawal({ ...claimed, expectedEthWei: "680000000000000001" }, mainnet, opts("j")).status, "BLOCK");
  assert.equal(verifyWithdrawal({ ...claimed, user: USER }, mainnet, opts("k")).status, "BLOCK");
  assert.equal(verifyStake(stake, fork, { ...opts("l"), minConfirmations: 64 }).status, "REVIEW");
});

test("evidence is not mutated and a REVIEW does not reserve the proof", () => {
  const before = structuredClone(fork);
  const ledger = createCaptureLedger();
  assert.equal(verifyStake(stake, fork, { ...opts("m", ledger), minConfirmations: 64 }).status, "REVIEW");
  assert.equal(verifyStake(stake, fork, opts("n", ledger)).status, "PASS");
  assert.deepEqual(fork, before);
});
