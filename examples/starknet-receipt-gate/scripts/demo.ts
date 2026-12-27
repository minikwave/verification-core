/**
 * starknet-receipt-gate — demo (PoC, synthetic data / test token only).
 *
 * Default: local devnet only.
 *   Prereqs:  starknet-devnet --seed 0   (local, default http://127.0.0.1:5050)
 *             cd contracts && scarb build  (with casm = true)
 *   Run:      cd scripts && npm run demo
 *   Refuses any RPC URL that is not localhost unless `--network sepolia` is passed.
 *
 * Sepolia (testnet, opt-in):  npm run demo -- --network sepolia
 *   Needs env: SEPOLIA_RPC, DEPLOYER_ADDRESS, DEPLOYER_PRIVATE_KEY, DEPLOYER_PUBLIC_KEY,
 *   OZ_CLASS_HASH, MERCHANT_ADDRESS (load them from a gitignored .env OUTSIDE the repo,
 *   e.g. `set -a; . ../../../../starknet-sepolia/.env; set +a`). Asserts chain id is
 *   SN_SEPOLIA and refuses anything else (never mainnet). Uses one throwaway deployer as
 *   registry owner + payer; merchant is a plain receiving address. Deploys the OZ account
 *   if needed. Refusal cases are sent on-chain with fixed resource bounds so they land as
 *   REVERTED transactions (fee paid in test STRK, no mUSD moves). Writes all tx hashes to
 *   ../docs/sepolia-run.json.
 *
 * Deploys a minimal MockERC20 (mUSD, 6 decimals, whole supply minted to the payer),
 * the ReceiptRegistry and the ReceiptGate; the payer approves the gate, then each
 * attempt calls ReceiptGate.pay *as the payer*. On PASS the gate pulls `amount` from
 * payer to merchant with a real ERC-20 transfer_from; on any refusal the tx reverts and
 * no tokens move. Prints, side by side, an off-chain pre-verdict (PASS/BLOCK) from the
 * real verification-core decision contract (decideCapture), the on-chain view verdict,
 * the pay() outcome, and real ERC-20 balances before/after.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Account, RpcProvider, Contract, CallData, config, constants } from "starknet";
import { createCaptureLedger } from "@minikwave/verification-core";
import { preVerdict, type Receipt, type Attempt } from "./prejudge.ts";

config.set("logLevel", "ERROR"); // silence devnet fee-estimation warnings
const decodeFelt = (v: unknown) => Buffer.from(BigInt(v as any).toString(16).padStart(2, "0"), "hex").toString("utf8");

const argv = process.argv.slice(2);
const ni = argv.indexOf("--network");
const NETWORK = ni >= 0 ? argv[ni + 1] : "devnet";
if (NETWORK !== "devnet" && NETWORK !== "sepolia") throw new Error(`Unknown --network ${NETWORK} (devnet | sepolia)`);
const SEPOLIA = NETWORK === "sepolia";
const RPC = SEPOLIA
  ? (process.env.SEPOLIA_RPC ?? "https://starknet-sepolia-rpc.publicnode.com")
  : (process.env.DEVNET_RPC ?? "http://127.0.0.1:5050");
if (!SEPOLIA && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(RPC)) {
  throw new Error(`Refusing non-local RPC ${RPC}: default mode is devnet-only (pass --network sepolia for testnet).`);
}
const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`missing env ${k}`); return v; };
const VOYAGER = "https://sepolia.voyager.online";
const log: Record<string, any> = { network: NETWORK, rpc: RPC, txs: {} as Record<string, string>, cases: [] as any[] };
const here = dirname(fileURLToPath(import.meta.url));
const ART = join(here, "..", "contracts", "target", "dev");
const load = (name: string) => ({
  contract: JSON.parse(readFileSync(join(ART, `receipt_gate_${name}.contract_class.json`), "utf8")),
  casm: JSON.parse(readFileSync(join(ART, `receipt_gate_${name}.compiled_contract_class.json`), "utf8")),
});


async function main() {
  const provider = new RpcProvider({ nodeUrl: RPC });
  let owner: Account, payer: Account, merchant: string;
  if (SEPOLIA) {
    const chain = await provider.getChainId();
    if (chain !== constants.StarknetChainId.SN_SEPOLIA) throw new Error(`Refusing chain ${chain}: --network sepolia requires SN_SEPOLIA`);
    owner = new Account({ provider, address: need("DEPLOYER_ADDRESS"), signer: need("DEPLOYER_PRIVATE_KEY") });
    payer = owner; // one throwaway testnet deployer = registry owner + payer
    merchant = need("MERCHANT_ADDRESS");
    let deployed = true;
    try { await provider.getClassHashAt(owner.address); } catch { deployed = false; }
    if (!deployed) {
      const pub = need("DEPLOYER_PUBLIC_KEY");
      const r = await owner.deployAccount({ classHash: need("OZ_CLASS_HASH"), constructorCalldata: CallData.compile({ publicKey: pub }), addressSalt: pub });
      await provider.waitForTransaction(r.transaction_hash);
      log.txs.deploy_account = r.transaction_hash;
      console.log(`deployed account ${r.contract_address} tx ${r.transaction_hash}`);
    }
  } else {
    const accs: any[] = (await (await fetch(`${RPC}/rpc`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "devnet_getPredeployedAccounts" }),
    })).json()).result;
    owner = new Account({ provider, address: accs[0].address, signer: accs[0].private_key });
    merchant = accs[1].address as string;
    payer = new Account({ provider, address: accs[2].address, signer: accs[2].private_key });
  }
  log.accounts = { owner: owner.address, payer: payer.address, merchant };

  // declare (skipped if the class already exists) + deploy, keeping both tx hashes
  const dd = async (name: string, constructorCalldata: any) => {
    const d = await owner.declareIfNot(load(name));
    if (d.transaction_hash) { await provider.waitForTransaction(d.transaction_hash); log.txs[`declare_${name}`] = d.transaction_hash; }
    const dep = await owner.deployContract({ classHash: d.class_hash, constructorCalldata });
    await provider.waitForTransaction(dep.transaction_hash);
    log.txs[`deploy_${name}`] = dep.transaction_hash;
    (log.classes ??= {})[name] = d.class_hash;
    return { deploy: { contract_address: dep.contract_address as string } };
  };
  const FUND = 5_000_000n; // 5.000000 mUSD to the payer
  const tok = await dd("MockERC20", CallData.compile({ recipient: payer.address, initial_supply: { low: FUND, high: 0n } }));
  const tokAddr = tok.deploy.contract_address;

  const reg = await dd("ReceiptRegistry", CallData.compile({ owner: owner.address }));
  const regAddr = reg.deploy.contract_address;
  const gate = await dd("ReceiptGate", CallData.compile({ registry: regAddr, token: tokAddr }));
  const gateAddr = gate.deploy.contract_address;
  console.log(`MockERC20 (mUSD) ${tokAddr}\nReceiptRegistry  ${regAddr}\nReceiptGate      ${gateAddr}`);
  console.log(`payer    ${payer.address}\nmerchant ${merchant}`);
  log.contracts = { MockERC20: tokAddr, ReceiptRegistry: regAddr, ReceiptGate: gateAddr };

  const registry = new Contract({ abi: load("ReceiptRegistry").contract.abi, address: regAddr, providerOrAccount: owner });
  // pay() is sent by the payer: the gate pulls funds from msg caller via transfer_from
  const gateC = new Contract({ abi: load("ReceiptGate").contract.abi, address: gateAddr, providerOrAccount: payer });
  const tokenAsPayer = new Contract({ abi: load("MockERC20").contract.abi, address: tokAddr, providerOrAccount: payer });
  const bal = async (a: string) => BigInt((await tokenAsPayer.call("balance_of", [a])) as any);
  const fmt = (v: bigint) => `${v / 1_000_000n}.${(v % 1_000_000n).toString().padStart(6, "0")}`;

  const wait = async (p: Promise<{ transaction_hash: string }>) => {
    const { transaction_hash } = await p;
    await provider.waitForTransaction(transaction_hash);
    return transaction_hash;
  };
  log.txs.set_gate = await wait(registry.invoke("set_gate", [gateAddr]));
  log.txs.approve = await wait(tokenAsPayer.invoke("approve", [gateAddr, { low: FUND, high: 0n }]));
  const payerStart = await bal(payer.address), merchantStart = await bal(merchant);
  console.log(`payer approved gate for ${fmt(FUND)} mUSD`);

  const now = (await provider.getBlock("latest")).timestamp;
  const AMT = 1_000_000n;
  const receipts: Receipt[] = [
    { hash: "0x5ec0de01", amount: AMT, payee: merchant, expiresAt: now + 3600 }, // happy + reuse
    { hash: "0x5ec0de02", amount: AMT, payee: merchant, expiresAt: now + 3600 }, // amount +1
    { hash: "0x5ec0de03", amount: AMT, payee: merchant, expiresAt: now - 1 },   // already expired
  ];
  for (const r of receipts) {
    log.txs[`record_${r.hash}`] = await wait(registry.invoke("record_receipt", [r.hash, { low: r.amount, high: 0n }, r.payee, r.expiresAt]));
  }

  const attempts: Attempt[] = [
    { label: "happy path", hash: receipts[0].hash, amount: AMT, payee: merchant },
    { label: "amount +1 minor unit", hash: receipts[1].hash, amount: AMT + 1n, payee: merchant },
    { label: "expired", hash: receipts[2].hash, amount: AMT, payee: merchant },
    { label: "reused receipt", hash: receipts[0].hash, amount: AMT, payee: merchant },
  ];
  const vcLedger = createCaptureLedger();
  const rows: Record<string, string>[] = [];
  let payBounds: any;
  for (const a of attempts) {
    const pB = await bal(payer.address), mB = await bal(merchant);
    const pre = preVerdict(receipts.find((r) => r.hash === a.hash), a, now, vcLedger);
    const view = decodeFelt(await gateC.call("validate_payment", [a.hash, { low: a.amount, high: 0n }, a.payee]));
    let onchain: string;
    let txHash: string | undefined;
    const call = gateC.populate("pay", [a.hash, { low: a.amount, high: 0n }, a.payee]);
    try {
      txHash = await wait(payer.execute(call));
      onchain = `EXECUTED ${txHash.slice(0, 12)}…`;
      if (SEPOLIA && !payBounds) {
        const rb = (await provider.getTransactionByHash(txHash) as any).resource_bounds;
        const b = (g: any) => ({ max_amount: BigInt(g.max_amount), max_price_per_unit: BigInt(g.max_price_per_unit) * 2n });
        payBounds = { l1_gas: b(rb.l1_gas), l2_gas: b(rb.l2_gas), l1_data_gas: b(rb.l1_data_gas) };
      }
    } catch (e: any) {
      const m = String(e?.message ?? e).match(/(AMOUNT_MISMATCH|RECEIPT_EXPIRED|RECEIPT_USED|PAYEE_MISMATCH|UNKNOWN_RECEIPT|INSUFFICIENT_ALLOWANCE|INSUFFICIENT_BALANCE)/);
      onchain = `REVERTED ${m ? m[1] : "(see error)"}`;
      if (SEPOLIA && payBounds) {
        // put the refusal on-chain: fixed bounds skip fee estimation, so the tx is included as REVERTED
        const { transaction_hash } = await payer.execute(call, { resourceBounds: payBounds });
        const rc: any = await provider.waitForTransaction(transaction_hash, { successStates: ["ACCEPTED_ON_L2", "ACCEPTED_ON_L1"] as any, errorStates: [] as any });
        txHash = transaction_hash;
        const reason = String(rc?.revert_reason ?? "").match(/(AMOUNT_MISMATCH|RECEIPT_EXPIRED|RECEIPT_USED|PAYEE_MISMATCH|UNKNOWN_RECEIPT)/);
        onchain = `${rc?.execution_status ?? "?"} ${reason ? reason[1] : (m ? m[1] : "")} ${txHash.slice(0, 12)}…`;
      }
    }
    const pA = await bal(payer.address), mA = await bal(merchant);
    rows.push({
      case: a.label, offchain: pre, validate: view, onchain,
      "payer before→after": `${fmt(pB)}→${fmt(pA)}`,
      "merchant before→after": `${fmt(mB)}→${fmt(mA)}`,
      "receipt used": String((await registry.call("get_receipt", [a.hash]) as any).used),
    });
    log.cases.push({ ...rows[rows.length - 1], tx: txHash ?? null });
  }
  console.table(rows);
  const payerEnd = await bal(payer.address), merchantEnd = await bal(merchant);
  console.log(`\nERC-20 totals (mUSD): payer ${fmt(payerStart)} → ${fmt(payerEnd)} | merchant ${fmt(merchantStart)} → ${fmt(merchantEnd)}`);
  console.log(`merchant delta = ${fmt(merchantEnd - merchantStart)} (expected exactly one ${fmt(AMT)} transfer)`);
  log.totals = { payer: [fmt(payerStart), fmt(payerEnd)], merchant: [fmt(merchantStart), fmt(merchantEnd)] };
  if (SEPOLIA) {
    log.finishedAt = new Date().toISOString();
    writeFileSync(join(here, "..", "docs", "sepolia-run.json"), JSON.stringify(log, null, 2) + "\n");
    for (const [k, h] of Object.entries(log.txs)) console.log(`${k.padEnd(28)} ${VOYAGER}/tx/${h}`);
    for (const c of log.cases) if (c.tx) console.log(`${c.case.padEnd(28)} ${VOYAGER}/tx/${c.tx}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
