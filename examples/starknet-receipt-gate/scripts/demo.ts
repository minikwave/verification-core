/**
 * starknet-receipt-gate — devnet demo (PoC, synthetic data only).
 *
 * Prereqs:  starknet-devnet --seed 0   (local, default http://127.0.0.1:5050)
 *           cd contracts && scarb build  (with casm = true)
 * Run:      cd scripts && npm run demo
 *
 * Deploys a minimal MockERC20 (mUSD, 6 decimals, whole supply minted to the payer),
 * the ReceiptRegistry and the ReceiptGate; the payer approves the gate, then each
 * attempt calls ReceiptGate.pay *as the payer*. On PASS the gate pulls `amount` from
 * payer to merchant with a real ERC-20 transfer_from; on any refusal the tx reverts and
 * no tokens move. Prints, side by side, an off-chain pre-verdict (PASS/BLOCK) from the
 * real verification-core decision contract (decideCapture), the on-chain view verdict,
 * the pay() outcome, and real ERC-20 balances before/after.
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
  const payer = new Account({ provider, address: accs[2].address, signer: accs[2].private_key });

  const FUND = 5_000_000n; // 5.000000 mUSD to the payer
  const tok = await owner.declareAndDeploy({
    ...load("MockERC20"),
    constructorCalldata: CallData.compile({ recipient: payer.address, initial_supply: { low: FUND, high: 0n } }),
  });
  const tokAddr = tok.deploy.contract_address;

  const reg = await owner.declareAndDeploy({ ...load("ReceiptRegistry"), constructorCalldata: CallData.compile({ owner: owner.address }) });
  const regAddr = reg.deploy.contract_address;
  const gate = await owner.declareAndDeploy({ ...load("ReceiptGate"), constructorCalldata: CallData.compile({ registry: regAddr, token: tokAddr }) });
  const gateAddr = gate.deploy.contract_address;
  console.log(`MockERC20 (mUSD) ${tokAddr}\nReceiptRegistry  ${regAddr}\nReceiptGate      ${gateAddr}`);
  console.log(`payer    ${payer.address}\nmerchant ${merchant}`);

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
  await wait(registry.invoke("set_gate", [gateAddr]));
  await wait(tokenAsPayer.invoke("approve", [gateAddr, { low: FUND, high: 0n }]));
  const payerStart = await bal(payer.address), merchantStart = await bal(merchant);
  console.log(`payer approved gate for ${fmt(FUND)} mUSD`);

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
    const pB = await bal(payer.address), mB = await bal(merchant);
    const pre = preVerdict(receipts.find((r) => r.hash === a.hash), a, now, vcLedger);
    const view = decodeFelt(await gateC.call("validate_payment", [a.hash, { low: a.amount, high: 0n }, a.payee]));
    let onchain: string;
    try {
      const tx = await wait(gateC.invoke("pay", [a.hash, { low: a.amount, high: 0n }, a.payee]));
      onchain = `EXECUTED ${tx.slice(0, 12)}…`;
    } catch (e: any) {
      const m = String(e?.message ?? e).match(/(AMOUNT_MISMATCH|RECEIPT_EXPIRED|RECEIPT_USED|PAYEE_MISMATCH|UNKNOWN_RECEIPT|INSUFFICIENT_ALLOWANCE|INSUFFICIENT_BALANCE)/);
      onchain = `REVERTED ${m ? m[1] : "(see error)"}`;
    }
    const pA = await bal(payer.address), mA = await bal(merchant);
    rows.push({
      case: a.label, offchain: pre, validate: view, onchain,
      "payer before→after": `${fmt(pB)}→${fmt(pA)}`,
      "merchant before→after": `${fmt(mB)}→${fmt(mA)}`,
      "receipt used": String((await registry.call("get_receipt", [a.hash]) as any).used),
    });
  }
  console.table(rows);
  const payerEnd = await bal(payer.address), merchantEnd = await bal(merchant);
  console.log(`\nERC-20 totals (mUSD): payer ${fmt(payerStart)} → ${fmt(payerEnd)} | merchant ${fmt(merchantStart)} → ${fmt(merchantEnd)}`);
  console.log(`merchant delta = ${fmt(merchantEnd - merchantStart)} (expected exactly one ${fmt(AMT)} transfer)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
