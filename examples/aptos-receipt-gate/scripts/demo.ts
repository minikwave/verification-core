/**
 * aptos-receipt-gate — local testnet demo (PoC, synthetic data only).
 *
 * Prereqs:  aptos node run-local-testnet --force-restart --assume-yes --no-txn-stream
 *           (REST http://127.0.0.1:8080, faucet http://127.0.0.1:8081)
 * Run:      cd scripts && npm i && npm run demo
 *
 * Generates throwaway in-memory accounts (admin/authority, payer, merchant), funds
 * them from the LOCAL faucet, compiles and publishes the Move package under the
 * admin address, creates the synthetic mUSD test asset, mints 5 mUSD to the payer,
 * then runs four attempts through receipt_gate::execute_gated *as the payer*.
 * For each it prints an off-chain pre-verdict (verification-core decideCapture +
 * expiry/payee/ed25519 checks), the on-chain view verdict, the committed tx
 * outcome, and real fungible-asset balances before/after.
 * No keys are written to disk. Refuses any node or faucet URL that is not localhost.
 * Aptos TESTNET (never mainnet): `npm run demo -- --network testnet` with
 * APTOS_TESTNET_KEYS=<keys JSON outside the repo>, accounts pre-funded from the
 * official testnet faucet (https://aptos.dev/network/faucet, Google sign-in).
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Account, Aptos, AptosConfig, Ed25519PrivateKey, Network } from "@aptos-labs/ts-sdk";
import { createCaptureLedger } from "@minikwave/verification-core";
import { preVerdict, receiptMessage, type Receipt, type Attempt } from "./prejudge.ts";

// Default: local testnet only (localhost guard). Aptos TESTNET only with an explicit
// `--network testnet` flag (never mainnet): pre-funded throwaway keys are read from the
// JSON file named by APTOS_TESTNET_KEYS (kept outside the repo), no faucet calls are made.
const ni = process.argv.indexOf("--network");
const NETWORK = ni >= 0 ? process.argv[ni + 1] : "local";
if (NETWORK !== "local" && NETWORK !== "testnet") throw new Error(`Unsupported --network ${NETWORK}: only local (default) or testnet. Never mainnet.`);
const TESTNET = NETWORK === "testnet";
const NODE = TESTNET ? "https://fullnode.testnet.aptoslabs.com/v1" : (process.env.APTOS_NODE_URL ?? "http://127.0.0.1:8080/v1");
const FAUCET = TESTNET ? "" : (process.env.APTOS_FAUCET_URL ?? "http://127.0.0.1:8081");
const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/;
if (!TESTNET) for (const u of [NODE, FAUCET]) {
  if (!local.test(u)) throw new Error(`Refusing non-local URL ${u}: pass --network testnet for Aptos testnet; nothing else is allowed.`);
}
const EXPECTED_CHAIN = TESTNET ? 2 : 4;
const explorer = (h: string) => `https://explorer.aptoslabs.com/txn/${h}?network=testnet`;
const txlog: string[] = [];

const here = dirname(fileURLToPath(import.meta.url));
const MOVE = join(here, "..", "move");
const APTOS_BIN = process.env.APTOS_BIN ?? "aptos";
const CODES: Record<number, string> = {
  0: "PASS", 1: "NOT_ADMIN", 2: "ALREADY_REGISTERED", 3: "UNKNOWN_RECEIPT", 4: "RECEIPT_USED",
  5: "RECEIPT_EXPIRED", 6: "AMOUNT_MISMATCH", 7: "PAYEE_MISMATCH", 8: "BAD_SIGNATURE",
};
const fmt = (v: bigint) => `${v / 1_000_000n}.${(v % 1_000_000n).toString().padStart(6, "0")}`;
const short = (h: string) => `${h.slice(0, 6)}…`;

async function main() {
  const aptos = new Aptos(TESTNET
    ? new AptosConfig({ network: Network.TESTNET })
    : new AptosConfig({ network: Network.CUSTOM, fullnode: NODE, faucet: FAUCET }));
  const info = await aptos.getLedgerInfo();
  if (info.chain_id !== EXPECTED_CHAIN) throw new Error(`chain_id ${info.chain_id} is not the expected ${NETWORK} chain (${EXPECTED_CHAIN})`);

  // Throwaway keys; the admin key is also the receipt authority key.
  let admin: Account, payer: Account, merchant: Account;
  if (TESTNET) {
    const f = process.env.APTOS_TESTNET_KEYS;
    if (!f) throw new Error("--network testnet needs APTOS_TESTNET_KEYS=<path to keys JSON outside the repo>");
    const k = JSON.parse(readFileSync(f, "utf8"));
    const load = (n: string) => Account.fromPrivateKey({ privateKey: new Ed25519PrivateKey(k[n].privateKey) });
    admin = load("admin"); payer = load("payer"); merchant = load("merchant");
    const apt = async (a: Account) => BigInt(await aptos.getAccountAPTAmount({ accountAddress: a.accountAddress }).catch(() => 0));
    const [ab, pb] = [await apt(admin), await apt(payer)];
    if (ab < 40_000_000n || pb < 5_000_000n) throw new Error(`testnet accounts not funded (admin ${ab} / payer ${pb} octas; need >=0.4 / >=0.05 APT). Fund them at https://aptos.dev/network/faucet (testnet).`);
  } else {
    admin = Account.generate(); payer = Account.generate(); merchant = Account.generate();
    await aptos.fundAccount({ accountAddress: admin.accountAddress, amount: 1_000_000_000, options: { waitForIndexer: false, timeoutSecs: 180 } });
    await aptos.fundAccount({ accountAddress: payer.accountAddress, amount: 1_000_000_000, options: { waitForIndexer: false, timeoutSecs: 180 } });
  }
  const A = admin.accountAddress.toString();
  const mod = `${A}::receipt_gate`;
  console.log(`network ${NETWORK} (chain_id ${info.chain_id})`);

  execFileSync(APTOS_BIN, ["move", "compile", "--package-dir", MOVE, "--save-metadata",
    "--named-addresses", `receipt_gate=${A}`], { stdio: "ignore" });
  const build = join(MOVE, "build", "AptosReceiptGate");
  const pub = await aptos.publishPackageTransaction({
    account: admin.accountAddress,
    metadataBytes: readFileSync(join(build, "package-metadata.bcs")),
    moduleBytecode: [readFileSync(join(build, "bytecode_modules", "receipt_gate.mv"))],
    // testnet: cap max gas so a single 1-APT faucet mint covers the publish (SDK default needs >1 APT)
    ...(TESTNET ? { options: { maxGasAmount: 300_000 } } : {}),
  });
  await submit(aptos, admin, pub, true, "publish package");

  const call = async (who: Account, fn: string, args: any[], mustSucceed = true, label = fn) =>
    submit(aptos, who, await aptos.transaction.build.simple({
      sender: who.accountAddress, data: { function: `${mod}::${fn}` as any, functionArguments: args },
    }), mustSucceed, label);
  const view = async (fn: string, args: any[]) =>
    (await aptos.view({ payload: { function: `${mod}::${fn}` as any, functionArguments: args } }))[0];
  const bal = async (a: string) => BigInt((await view("balance", [a])) as string);

  const pubkey = admin.publicKey.toUint8Array();
  await call(admin, "init", [pubkey]);
  const FUND = 5_000_000n;
  await call(admin, "mint_test", [payer.accountAddress.toString(), FUND]);
  const M = merchant.accountAddress.toString(), P = payer.accountAddress.toString();
  console.log(`receipt_gate module ${mod}\npayer    ${P}\nmerchant ${M}\npayer funded ${fmt(FUND)} mUSD (synthetic test FA)`);

  const nowChain = async () => Math.floor(Number((await aptos.getLedgerInfo()).ledger_timestamp) / 1e6);
  const now0 = await nowChain();
  const RUN = TESTNET ? `:${now0}` : ""; // unique receipt hashes per public-testnet run
  const H = (s: string) => new Uint8Array(createHash("sha256").update(s + RUN).digest());
  const m0 = await bal(merchant.accountAddress.toString());
  const registry = new Map<string, Receipt>();
  const sigs = new Map<string, Uint8Array>();
  const record = async (label: string, amount: bigint, ttl: number) => {
    const r: Receipt = { hash: H(`demo-receipt:${label}`), amount, payee: M, expiresAt: now0 + ttl };
    await call(admin, "record_receipt", [r.hash, r.amount, r.payee, r.expiresAt], true, `record_receipt ${label}`);
    registry.set(label, r);
    sigs.set(label, admin.sign(receiptMessage(r.hash, r.amount, r.payee, r.expiresAt)).toUint8Array());
    return r;
  };
  const rHappy = await record("order-1", 1_000_000n, 600);
  const rAmount = await record("order-2", 1_000_000n, 600);
  const rExpired = await record("order-3", 1_000_000n, 3);
  // wait until the chain clock passes order-3's expires_at
  for (let i = 0; i < 40 && (await nowChain()) < rExpired.expiresAt; i++) await new Promise(s => setTimeout(s, 500));

  const cases: { name: string; key: string; amount: bigint }[] = [
    { name: "happy path", key: "order-1", amount: rHappy.amount },
    { name: "amount +1 minor unit", key: "order-2", amount: rAmount.amount + 1n },
    { name: "expired", key: "order-3", amount: rExpired.amount },
    { name: "reused receipt", key: "order-1", amount: rHappy.amount },
  ];
  const ledger = createCaptureLedger();
  const rows: string[][] = [];
  for (const c of cases) {
    const r = registry.get(c.key)!;
    const a: Attempt = { label: c.name, hash: r.hash, amount: c.amount, payee: M, signature: sigs.get(c.key)! };
    const offchain = preVerdict(r, a, await nowChain(), pubkey, ledger);
    const validate = CODES[Number(await view("validate_payment", [a.hash, a.amount, a.payee, a.signature]))];
    const pb = await bal(P), mb = await bal(M);
    const res = await call(payer, "execute_gated", [a.hash, a.amount, a.payee, a.signature], false, `execute_gated: ${c.name}`);
    const pa = await bal(P), ma = await bal(M);
    const used = (await view("is_used", [a.hash])) as boolean;
    const onchain = res.success ? `EXECUTED ${short(res.hash)}` : `ABORTED ${abortName(res.vm_status)}`;
    rows.push([c.name, offchain, validate, onchain, `${fmt(pb)}→${fmt(pa)}`, `${fmt(mb)}→${fmt(ma)}`, String(used)]);
  }
  const head = ["case", "offchain", "validate", "onchain", "payer mUSD", "merchant mUSD", "receipt used"];
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => r[i].length)) + 2);
  console.log("\n" + [head, ...rows].map(r => r.map((x, i) => x.padEnd(w[i])).join("").trimEnd()).join("\n"));
  const agree = rows.every(r => (r[1] === "PASS") === r[3].startsWith("EXECUTED"));
  console.log(`\noff-chain verdict and on-chain result agree on all ${rows.length} cases: ${agree}`);
  console.log(`total moved payer→merchant: ${fmt((await bal(M)) - m0)} mUSD (expected 1.000000)`);
  console.log("\ntransactions:\n" + txlog.join("\n"));
  if (!agree) process.exitCode = 1;
}

function abortName(vm: string): string {
  const m = /0x([0-9a-f]+)\)?:?\s*$/i.exec(vm) ?? /\(0x([0-9a-f]+)\)/i.exec(vm) ?? /code (\d+)/.exec(vm);
  const named = Object.values(CODES).find(n => vm.includes(`E_${n}`));
  if (named) return named;
  return m ? (CODES[parseInt(m[1], 16)] ?? vm) : vm;
}

async function submit(aptos: Aptos, who: Account, transaction: any, mustSucceed: boolean, label = "tx") {
  const pending = await aptos.signAndSubmitTransaction({ signer: who, transaction });
  const tx: any = await aptos.waitForTransaction({ transactionHash: pending.hash, options: { checkSuccess: false, timeoutSecs: 180 } });
  txlog.push(`${label.padEnd(36)} ${tx.success ? "EXECUTED" : "ABORTED "} ${tx.hash}${TESTNET ? `  ${explorer(tx.hash)}` : ""}`);
  if (mustSucceed && !tx.success) throw new Error(`tx ${pending.hash} failed: ${tx.vm_status}`);
  return { hash: tx.hash as string, success: tx.success as boolean, vm_status: tx.vm_status as string };
}

main().catch(e => { console.error(e); process.exit(1); });
