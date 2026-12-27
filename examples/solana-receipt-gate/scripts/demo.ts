// Local demo: 4 cases against solana-test-validator (localhost only).
// Prints off-chain verdict (verification-core decideCapture), on-chain result,
// and SPL token balances before/after for each case.
//
//   solana-test-validator --reset --bpf-program <PROGRAM_ID> ../program/target/deploy/solana_receipt_gate.so
//   PROGRAM_ID=<PROGRAM_ID> npm run demo
//
// All keypairs here are throwaway and generated in memory; nothing is written to disk.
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
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { createCaptureLedger } from "@minikwave/verification-core";
import { preVerdict, type Receipt } from "./prejudge.ts";

const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8899";
const host = new URL(RPC).hostname;
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) {
  console.error(`refusing non-localhost RPC ${RPC}: this demo is local-validator only (no devnet/mainnet funds)`);
  process.exit(2);
}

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

async function send(ix: TransactionInstruction, signers: Keypair[]): Promise<string> {
  return sendAndConfirmTransaction(conn, new Transaction().add(ix), signers, { commitment: "confirmed", skipPreflight: true });
}

async function chainNow(): Promise<number> {
  const a = await conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
  return Number(a!.data.readBigInt64LE(32)); // Clock.unix_timestamp
}

async function airdrop(pk: PublicKey) {
  const sig = await conn.requestAirdrop(pk, 2 * LAMPORTS_PER_SOL);
  await conn.confirmTransaction(sig, "confirmed");
}

async function main() {
  const version = await conn.getVersion();
  if (await conn.getAccountInfo(configPda())) {
    console.error("config PDA already exists (demo already ran on this ledger): restart solana-test-validator with --reset");
    process.exit(3);
  }
  const authority = Keypair.generate();
  const payer = Keypair.generate();
  const merchant = Keypair.generate();
  for (const k of [authority, payer, merchant]) await airdrop(k.publicKey);

  const mint = await createMint(conn, authority, authority.publicKey, null, 6);
  const payerAta = await createAccount(conn, authority, mint, payer.publicKey, Keypair.generate());
  const merchantAta = await createAccount(conn, authority, mint, merchant.publicKey, Keypair.generate());
  await mintTo(conn, authority, mint, payerAta, authority, 5_000_000n);

  await send(new TransactionInstruction({
    programId: PID,
    keys: [
      { pubkey: authority.publicKey, isSigner: true, isWritable: true },
      { pubkey: configPda(), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([0]),
  }), [authority]);

  const bal = async (a: PublicKey) => (await getAccount(conn, a, "confirmed")).amount;
  const ledger = createCaptureLedger();
  const known = new Map<string, Receipt>();

  async function record(label: string, amount: bigint, expiresAt: number) {
    const h = createHash("sha256").update(`synthetic-receipt:${label}:${PID.toBase58()}`).digest();
    await send(new TransactionInstruction({
      programId: PID,
      keys: [
        { pubkey: authority.publicKey, isSigner: true, isWritable: true },
        { pubkey: configPda(), isSigner: false, isWritable: false },
        { pubkey: receiptPda(h), isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([Buffer.from([1]), h, u64(amount), merchant.publicKey.toBuffer(), i64(BigInt(expiresAt))]),
    }), [authority]);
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
      }), [payer]);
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

  console.log(`# solana-test-validator ${version["solana-core"]} at ${RPC} (local only). Synthetic data, throwaway in-memory keypairs, test mint.`);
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
  if (!agree || endMerchant - startMerchant !== 1_000_000n) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
