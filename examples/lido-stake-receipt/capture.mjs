// Records chain evidence as a fixture. Read-only: it calls only eth_chainId,
// eth_blockNumber, eth_getBlockByNumber, eth_getTransactionReceipt and eth_call.
// No keys, no signing, no eth_sendTransaction.
//
//   node capture.mjs <rpcUrl> <label> --tx <hash> [--tx <hash>] [--status <requestId>] > out.json
import { WITHDRAWAL_QUEUE, STETH, SELECTOR_GET_WITHDRAWAL_STATUS, word, toAddr, toUint } from "./lido.mjs";

const READ_ONLY = new Set(["eth_chainId", "eth_blockNumber", "eth_getBlockByNumber", "eth_getTransactionReceipt", "eth_call"]);
let nextId = 1;
export async function rpc(url, method, params) {
  if (!READ_ONLY.has(method)) throw new Error("refusing non read-only method " + method);
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }) });
  const body = await res.json();
  if (body.error) throw new Error(method + ": " + JSON.stringify(body.error));
  return body.result;
}

const keepLog = l => ({ address: l.address.toLowerCase(), topics: l.topics, data: l.data, logIndex: Number(l.logIndex) });
const watched = new Set([STETH, WITHDRAWAL_QUEUE]);

export async function withdrawalStatus(url, ids, blockTag) {
  const n = ids.length;
  const enc = v => BigInt(v).toString(16).padStart(64, "0");
  const data = SELECTOR_GET_WITHDRAWAL_STATUS + enc(32) + enc(n) + ids.map(enc).join("");
  const out = await rpc(url, "eth_call", [{ to: WITHDRAWAL_QUEUE, data }, blockTag]);
  const len = Number(toUint(word(out, 1)));
  const rows = [];
  for (let i = 0; i < len; i++) {
    const b = 2 + 6 * i;
    rows.push({ requestId: String(ids[i]), amountOfStETH: toUint(word(out, b)), amountOfShares: toUint(word(out, b + 1)),
      owner: toAddr(word(out, b + 2)), timestamp: Number(toUint(word(out, b + 3))),
      isFinalized: toUint(word(out, b + 4)) === "1", isClaimed: toUint(word(out, b + 5)) === "1" });
  }
  return rows;
}

export async function capture(url, label, txs, statusIds) {
  const chainId = Number(await rpc(url, "eth_chainId", []));
  const head = await rpc(url, "eth_getBlockByNumber", ["latest", false]);
  const receipts = {};
  for (const hash of txs) {
    const r = await rpc(url, "eth_getTransactionReceipt", [hash]);
    if (!r) { receipts[hash] = null; continue; }
    const block = await rpc(url, "eth_getBlockByNumber", [r.blockNumber, false]);
    receipts[hash.toLowerCase()] = { transactionHash: r.transactionHash.toLowerCase(), status: Number(r.status),
      from: r.from.toLowerCase(), to: r.to?.toLowerCase() ?? null, blockNumber: Number(r.blockNumber),
      blockHash: r.blockHash, blockTimestamp: Number(block.timestamp),
      logs: r.logs.filter(l => watched.has(l.address.toLowerCase())).map(keepLog) };
  }
  const withdrawalStatus_ = statusIds.length ? await withdrawalStatus(url, statusIds, head.number) : [];
  return { label, chainId, source: url.replace(/\/\/.*@/, "//"), head: { number: Number(head.number), timestamp: Number(head.timestamp) },
    receipts, withdrawalStatus: withdrawalStatus_ };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [url, label, ...rest] = process.argv.slice(2);
  const txs = [], ids = [];
  for (let i = 0; i < rest.length; i += 2) (rest[i] === "--tx" ? txs : ids).push(rest[i + 1]);
  console.log(JSON.stringify(await capture(url, label, txs, ids), null, 2));
}
