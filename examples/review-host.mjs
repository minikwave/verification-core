// A trusted application owns the database, adapter and identity resolver.
// Operators receive a local endpoint and their individual credentials only.
import { createServer } from "node:http";
import { once } from "node:events";
import { openSqliteCaptureLedger } from "@minikwave/verification-core/sqlite";

export async function startReviewHost({ file, provider, resolveOperator, isSessionActive, reviewAfterMs, port = 0 }) {
  const ledger = openSqliteCaptureLedger(file, { workMode: "external", reviewAfterMs, resolveOperator, isSessionActive });
  const server = createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "POST" || req.url !== "/review" || req.headers.origin ||
        req.headers["content-type"] !== "application/json") return send(400, { error: "invalid request" });
    const credential = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(req.headers.authorization)?.[1];
    if (!credential) return send(403, { error: "forbidden" });
    try {
      let raw = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 4096) return send(413, { error: "too large" });
      }
      const request = JSON.parse(raw);
      const { command, id, attempt, reference, approvalId } = request;
      const fields = {
        list: ["command"], history: ["command", "id"], check: ["command", "id", "attempt"],
        approve: ["command", "id", "attempt", "reference"],
        redeliver: ["command", "id", "attempt", "reference", ...(isSessionActive ? ["approvalId"] : [])],
      };
      if (!Object.hasOwn(fields, command) || typeof command !== "string" ||
          Object.keys(request).length !== fields[command].length ||
          !fields[command].every(name => Object.hasOwn(request, name))) {
        return send(400, { error: "invalid fields" });
      }
      if (command === "list") return send(200, ledger.overdueOperations(credential));
      if (command === "history") return send(200, ledger.reviewHistory(id, credential));
      if (command === "approve") {
        return send(200, ledger.approveExternal(id, { credential, attempt, reference }));
      }
      const result = await ledger.reconcileExternal(id, {
        credential, attempt, lookup: provider.lookup,
        redeliver: command === "redeliver" ? { reference, approvalId, executeOnce: provider.executeOnce } : undefined,
      });
      send(200, result);
    } catch (error) {
      if (error.code === "ERR_REVIEW_FORBIDDEN") return send(403, { error: "forbidden" });
      send(409, { error: "review unavailable" });
    }
  });
  try {
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
  } catch (error) {
    ledger.close();
    throw error;
  }
  return {
    port: server.address().port,
    async close() {
      await new Promise(resolve => server.close(resolve));
      ledger.close();
    },
  };
}
