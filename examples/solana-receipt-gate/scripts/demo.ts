// Demo: 4 cases against solana-test-validator (default, localhost only) or Solana DEVNET
// (only with the explicit `--network devnet` flag).
// Prints off-chain verdict (verification-core decideCapture), on-chain result,
// and SPL token balances before/after for each case.
//
//   Local (default):
//     solana-test-validator --reset --bpf-program <PROGRAM_ID> ../program/target/deploy/solana_receipt_gate.so
//     PROGRAM_ID=<PROGRAM_ID> npm run demo
//
//   Devnet (explicit opt-in; test mint only, never mainnet):
//     PROGRAM_ID=<deployed id> FUNDER_KEYPAIR=<path to a throwaway devnet keypair OUTSIDE the repo> \
//       npm run demo -- --network devnet
//     The funder is the receipt authority and pays rent/fees; payer and merchant are throwaway
//     in-memory keypairs funded with a few lamports by the funder (devnet airdrops are rate-limited).
//     The script checks the cluster genesis hash and refuses anything that is not devnet.
//
// Local mode: all keypairs are throwaway and generated in memory; nothing is written to disk.
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
  LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import { createMint, createAccount, mintTo, getAccount, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { createCaptureLedger } from "@minikwave/verification-core";
import { preVerdict, type Receipt } from "./prejudge.ts";

const argv = process.argv.slice(2);
const netIdx = argv.indexOf("--network");
const NETWORK = netIdx >= 0 ? argv[netIdx + 1] : "localhost";
if (!["localhost", "devnet"].includes(NETWORK)) {
  console.error(`unsupported --network ${NETWORK}: only localhost (default) and devnet are allowed`);
  process.exit(2);
}
const DEVNET = NETWORK === "devnet";
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const RPC = DEVNET
  ? (process.env.DEVNET_RPC_URL ?? "https://api.devnet.solana.com")
  : (process.env.RPC_URL ?? "http://127.0.0.1:8899");
const host = new URL(RPC).hostname;
if (!DEVNET && !["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) {
  console.error(`refusing non-localhost RPC ${RPC}: default mode is local-validator only (use --network devnet for devnet)`);
  process.exit(2);
}
if (DEVNET && /mainnet/i.test(host)) {
  console.error(`refusing ${RPC}: devnet mode never talks to mainnet`);
  process.exit(2);
}
const explorer = (kind: "tx" | "address", id: string) =>
  `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;
const sigs: { step: string; sig: string }[] = [];

function programId(): PublicKey {
  if (process.env.PROGRAM_ID) return new PublicKey(process.env.PROGRAM_ID);
  const kp = new URL("../program/target/deploy/solana_receipt_gate-keypair.json", import.meta.url);
  if (!existsSync(kp)) throw new Error("set PROGRAM_ID or build the program first (cargo build-sbf)");
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(kp, "utf8")))).publicKey;
}

const ERR: Record<number, string> = {
  1: "INVALID_INSTRUCTION", 2: "UNKNOWN_RECEIPT", 3: "RECEIPT_USED", 4: "RECEIPT_EXPIRED",
  5: "AMOUNT_MISMATCH", 6: "PAYEE_MISMATCH", 7: "NOT_AUTHORITY", 8: "ALREADY_REGISTERED",
  9: "ALREADY_INITIALIZED", 10: "BAD_TOKEN_PROGRAM", 11: "BAD_ACCOUNT",
};

const conn = new Connection(RPC, "confirmed");
const PID = programId();
const u64 = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
const i64 = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigInt64LE(n); return b; };
const configPda = () => PublicKey.findProgramAddressSync([Buffer.from("config")], PID)[0];
const receiptPda = (h: Buffer) => PublicKey.findProgramAddressSync([Buffer.from("receipt"), h], PID)[0];
const fmt = (n: bigint) => `${n / 1_000_000n}.${(n % 1_000_000n).toString().padStart(6, "0")}`;

async function send(ix: TransactionInstruction, signers: Keypair[], step = "tx"): Promise<string> {
  try {
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), signers, { commitment: "confirmed", skipPreflight: true });
    sigs.push({ step, sig });
    return sig;
  } catch (e: any) {
    const m = String(e?.message ?? e).match(/[Tt]ransaction ([1-9A-HJ-NP-Za-km-z]{64,90})/) ;
    const sig = e?.signature ?? m?.[1];
    if (sig) { sigs.push({ step: `${step} (FAILED on-chain)`, sig }); e.failedSig = sig; }
    throw e;
  }
}

async function chainNow(): Promise<number> {
  const a = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
  return Number(a!.data.readBigInt64LE(32)); // Clock.unix_timestamp
}

async function airdrop(pk: PublicKey) {
  const sig = await conn.requestAirdrop(pk, 2 * LAMPORTS_PER_SOL);
  await conn.confirmTransaction(sig, "confirmed");
}

function loadFunder(): Keypair {
  const p = process.env.FUNDER_KEYPAIR;
  if (!p || !existsSync(p)) {
    console.error("--network devnet needs FUNDER_KEYPAIR=<path to a throwaway funded devnet keypair outside the repo>");
    process.exit(2);
  }
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, "utf8"))));
}

async function main() {
  const version = await conn.getVersion();
  let authority: Keypair;
  const payer = Keypair.generate();
  const merchant = Keypair.generate();
  const runTag = DEVNET ? randomBytes(4).toString("hex") : "local";
  let needInit = true;
  if (DEVNET) {
    const genesis = await conn.getGenesisHash();
    if (genesis !== DEVNET_GENESIS) {
      console.error(`refusing: genesis ${genesis} is not Solana devnet (${DEVNET_GENESIS})`);
      process.exit(2);
    }
    authority = loadFunder();
    const cfg = await conn.getAccountInfo(configPda());
    if (cfg) {
      if (!cfg.owner.equals(PID) || !new PublicKey(cfg.data.subarray(1, 33)).equals(authority.publicKey)) {
        console.error("config PDA exists with a different authority; use the funder that initialized it");
        process.exit(3);
      }
      needInit = false; // re-run on an already initialized devnet program
    }
    const fund = (to: PublicKey, lamports: number) => send(
      SystemProgram.transfer({ fromPubkey: authority.publicKey, toPubkey: to, lamports }), [authority], "fund throwaway key");
    await fund(payer.publicKey, 0.01 * LAMPORTS_PER_SOL); // fees for 4 pay txs
  } else {
    if (await conn.getAccountInfo(configPda())) {
      console.error("config PDA already exists (demo already ran on this ledger): restart solana-test-validator with --reset");
      process.exit(3);
    }
    authority = Keypair.generate();
    for (const k of [authority, payer, merchant]) await airdrop(k.publicKey);
  }

  const mint = await createMint(conn, authority, authority.publicKey, null, 6);
  const payerAta = await createAccount(conn, authority, mint, payer.publicKey, Keypair.generate());
  const merchantAta = await createAccount(conn, authority, mint, merchant.publicKey, Keypair.generate());
  sigs.push({ step: "mint_to payer 5.000000 test tokens", sig: await mintTo(conn, authority, mint, payerAta, authority, 5_000_000n) });

  if (needInit) await send(new TransactionInstruction({
    programId: PID,
    keys: [
      { pubkey: authority.publicKey, isSigner: true, isWritable: true },
      { pubkey: configPda(), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([0]),
  }), [authority], "init_config");

  const bal = async (a: PublicKey) => (await getAccount(conn, a, "confirmed")).amount;
  const ledger = createCaptureLedger();
  const known = new Map<string, Receipt>();

  async function record(label: string, amount: bigint, expiresAt: number) {
    const h = createHash("sha256").update(`synthetic-receipt:${label}:${runTag}:${PID.toBase58()}`).digest();
    await send(new TransactionInstruction({
      programId: PID,
      keys: [
        { pubkey: authority.publicKey, isSigner: true, isWritable: true },
        { pubkey: configPda(), isSigner: false, isWritable: false },
        { pubkey: receiptPda(h), isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([Buffer.from([1]), h, u64(amount), merchant.publicKey.toBuffer(), i64(BigInt(expiresAt))]),
    }), [authority], `record_receipt ${label}`);
    known.set(h.toString("hex"), { hash: h.toString("hex"), amount, payee: merchant.publicKey.toBase58(), expiresAt });
    return h;
  }

  async function payCase(label: string, h: Buffer, amount: bigint) {
    const now = await chainNow();
    const offchain = preVerdict(known.get(h.toString("hex")), {
      label, hash: h.toString("hex"), amount, payee: merchant.publicKey.toBase58(),
    }, now, ledger);
    const [p0, m0] = [await bal(payerAta), await bal(merchantAta)];
    let onchain: string;
    try {
      const sig = await send(new TransactionInstruction({
        programId: PID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: false },
          { pubkey: receiptPda(h), isSigner: false, isWritable: true },
          { pubkey: payerAta, isSigner: false, isWritable: true },
          { pubkey: merchantAta, isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([Buffer.from([2]), h, u64(amount), merchant.publicKey.toBuffer()]),
      }), [payer], `pay ${label}`);
      onchain = `EXECUTED ${sig.slice(0, 10)}…`;
    } catch (e: any) {
      const text = `${String(e?.message ?? e)} ${JSON.stringify(e?.transactionError ?? {})} ${(e?.logs ?? e?.transactionLogs ?? []).join(" ")}`;
      const m = text.match(/custom program error: 0x([0-9a-f]+)/i);
      const j = text.match(/"?Custom"?\s*:\s*(\d+)/);
      const code = m ? parseInt(m[1], 16) : j ? Number(j[1]) : -1;
      if (code < 0) console.error("unparsed failure:", text.slice(0, 400));
      onchain = `FAILED ${ERR[code] ?? "UNKNOWN"}`;
    }
    const [p1, m1] = [await bal(payerAta), await bal(merchantAta)];
    const acct = await conn.getAccountInfo(receiptPda(h), "confirmed");
    const used = acct ? String(acct.data[49] === 1) : "n/a";
    return { case: label, offchain, onchain, "payer before→after": `${fmt(p0)}→${fmt(p1)}`, "merchant before→after": `${fmt(m0)}→${fmt(m1)}`, "receipt used": used };
  }

  const now = await chainNow();
  const hHappy = await record("happy", 1_000_000n, now + 3600);
  const hAmount = await record("amount", 1_000_000n, now + 3600);
  const hExpired = await record("expired", 1_000_000n, now - 1);

  const startPayer = await bal(payerAta), startMerchant = await bal(merchantAta);
  const rows = [];
  rows.push(await payCase("happy path", hHappy, 1_000_000n));
  rows.push(await payCase("amount +1 minor unit", hAmount, 1_000_001n));
  rows.push(await payCase("expired", hExpired, 1_000_000n));
  rows.push(await payCase("reused receipt", hHappy, 1_000_000n));

  console.log(DEVNET
    ? `# Solana DEVNET (${version["solana-core"]}) at ${RPC}. Synthetic receipts, test mint, throwaway payer/merchant. Not mainnet.`
    : `# solana-test-validator ${version["solana-core"]} at ${RPC} (local only). Synthetic data, throwaway in-memory keypairs, test mint.`);
  console.log(`# 'receipt used' on the reused row is true from the earlier happy-path consumption; the reused pay itself failed and moved nothing.\n`);
  console.log(`program  ${PID.toBase58()}`);
  console.log(`mint     ${mint.toBase58()} (test mint, 6 decimals)`);
  console.log(`payer    ${payer.publicKey.toBase58()}`);
  console.log(`merchant ${merchant.publicKey.toBase58()}`);
  console.table(rows);
  const endPayer = await bal(payerAta), endMerchant = await bal(merchantAta);
  console.log(`\nSPL totals: payer ${fmt(startPayer)} → ${fmt(endPayer)} | merchant ${fmt(startMerchant)} → ${fmt(endMerchant)}`);
  console.log(`merchant delta = ${fmt(endMerchant - startMerchant)} (expected exactly one 1.000000 transfer)`);
  const agree = rows.every((r) => (r.offchain === "PASS") === r.onchain.startsWith("EXECUTED"));
  console.log(`off-chain vs on-chain agreement: ${agree ? "4/4" : "MISMATCH"}`);
  if (DEVNET) {
    console.log(`\nexplorer (devnet):`);
    console.log(`program  ${explorer("address", PID.toBase58())}`);
    console.log(`mint     ${explorer("address", mint.toBase58())}`);
    for (const { step, sig } of sigs) console.log(`${step.padEnd(36)} ${explorer("tx", sig)}`);
  }
  if (!agree || endMerchant - startMerchant !== 1_000_000n) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
