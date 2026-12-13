import { journal } from "./journal.mjs";

const [file, url, mode] = process.argv.slice(2);
const db = journal(file);
try {
  // A restarted process discovers unfinished work from disk, not the caller.
  const operation = mode === "retry" ? process.argv[5] : db.pending()[0];
  if (!operation) throw Error("Missing job");
  const result = await db.process(operation, {
    async send() {
      try {
        const response = await fetch(url, { method: "POST", redirect: "error",
          body: operation, signal: AbortSignal.timeout(30000) });
        return response.ok;
      } catch { return false; }
    },
    async read() {
      const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw Error("Incomplete history");
      return response.json();
    },
  }, () => {
    if (mode === "after-confirm") process.kill(process.pid, "SIGKILL");
  });
  process.send(result);
} finally { db.close(); }
