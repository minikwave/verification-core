/**
 * starknet-receipt-gate — devnet demo (PoC, synthetic data only).
 *
 * Prereqs:  starknet-devnet --seed 0   (local, default http://127.0.0.1:5050)
 *           cd contracts && scarb build  (with casm = true)
 * Run:      cd scripts && npm run demo
 *
 * Prints, side by side, an off-chain pre-verdict (PASS/BLOCK) from the real
 * verification-core decision contract (decideCapture) and the on-chain result of ReceiptGate.pay.
 * Never targets Sepolia/mainnet: refuses any RPC URL that is not localhost.
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Account, RpcProvider, Contract, CallData, config } from "starknet";
import { createCaptureLedger } from "@minikwave/verification-core";
import { preVerdict, type Receipt, type Attempt } from "./prejudge.ts";

config.set("logLevel", "ERROR"); // silence devnet fee-estimation warnings
const decodeFelt = (v: unknown) => Buffer.from(BigInt(v as any).toString(16).padStart(2, "0"), "hex").toString("utf8");

const RPC = process.env.DEVNET_RPC ?? "http://127.0.0.1:5050";
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(RPC)) {
  throw new Error(`Refusing non-local RPC ${RPC}: this PoC is devnet-only.`);
}
const here = dirname(fileURLToPath(import.meta.url));
const ART = join(here, "..", "contracts", "target", "dev");
const load = (name: string) => ({
  contract: JSON.parse(readFileSync(join(ART, `receipt_gate_${name}.contract_class.json`), "utf8")),
  casm: JSON.parse(readFileSync(join(ART, `receipt_gate_${name}.compiled_contract_class.json`), "utf8")),
});


async function main() {
  const provider = new RpcProvider({ nodeUrl: RPC });
  const accs: any[] = (await (await fetch(`${RPC}/rpc`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "devnet_getPredeployedAccounts" }),
  })).json()).result;
  const owner = new Account({ provider, address: accs[0].address, signer: accs[0].private_key });
  const merchant = accs[1].address as string;

  const reg = await owner.declareAndDeploy({ ...load("ReceiptRegistry"), constructorCalldata: CallData.compile({ owner: owner.address }) });
  const regAddr = reg.deploy.contract_address;
  const gate = await owner.declareAndDeploy({ ...load("ReceiptGate"), constructorCalldata: CallData.compile({ registry: regAddr }) });
  const gateAddr = gate.deploy.contract_address;
  console.log(`ReceiptRegistry ${regAddr}\nReceiptGate     ${gateAddr}`);

  const registry = new Contract({ abi: load("ReceiptRegistry").contract.abi, address: regAddr, providerOrAccount: owner });
  const gateC = new Contract({ abi: load("ReceiptGate").contract.abi, address: gateAddr, providerOrAccount: owner });

  const wait = async (p: Promise<{ transaction_hash: string }>) => {
    const { transaction_hash } = await p;
    await provider.waitForTransaction(transaction_hash);
    return transaction_hash;
  };
  await wait(registry.invoke("set_gate", [gateAddr]));

  const now = (await provider.getBlock("latest")).timestamp;
  const AMT = 1_000_000n;
  const receipts: Receipt[] = [
    { hash: "0x5ec0de01", amount: AMT, payee: merchant, expiresAt: now + 600 }, // happy + reuse
    { hash: "0x5ec0de02", amount: AMT, payee: merchant, expiresAt: now + 600 }, // amount +1
    { hash: "0x5ec0de03", amount: AMT, payee: merchant, expiresAt: now - 1 },   // already expired
  ];
  for (const r of receipts) {
    await wait(registry.invoke("record_receipt", [r.hash, { low: r.amount, high: 0n }, r.payee, r.expiresAt]));
  }

  const attempts: Attempt[] = [
    { label: "happy path", hash: receipts[0].hash, amount: AMT, payee: merchant },
    { label: "amount +1 minor unit", hash: receipts[1].hash, amount: AMT + 1n, payee: merchant },
    { label: "expired", hash: receipts[2].hash, amount: AMT, payee: merchant },
    { label: "reused receipt", hash: receipts[0].hash, amount: AMT, payee: merchant },
  ];
  const vcLedger = createCaptureLedger();
  const rows: Record<string, string>[] = [];
  for (const a of attempts) {
    const before = BigInt((await gateC.call("total_paid", [])) as any);
    const pre = preVerdict(receipts.find((r) => r.hash === a.hash), a, now, vcLedger);
    const view = decodeFelt(await gateC.call("validate_payment", [a.hash, { low: a.amount, high: 0n }, a.payee]));
    let onchain: string;
    try {
      const tx = await wait(gateC.invoke("pay", [a.hash, { low: a.amount, high: 0n }, a.payee]));
      onchain = `EXECUTED ${tx.slice(0, 12)}…`;
    } catch (e: any) {
      const m = String(e?.message ?? e).match(/(AMOUNT_MISMATCH|RECEIPT_EXPIRED|RECEIPT_USED|PAYEE_MISMATCH|UNKNOWN_RECEIPT)/);
      onchain = `REVERTED ${m ? m[1] : "(see error)"}`;
    }
    const after = BigInt((await gateC.call("total_paid", [])) as any);
    rows.push({ case: a.label, offchain: pre, validate: view, onchain, moved: (after - before).toString() });
  }
  console.table(rows);
}

main().catch((e) => { console.error(e); process.exit(1); });
