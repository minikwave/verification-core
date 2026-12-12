import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { once } from "node:events";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { toNodeHandler } from "better-auth/node";

// Private identity database. Only the server can provision, revoke or change
// roles. The public surface of this loopback example is a login/logout allowlist.
export async function openDirectory({ file, secret, expiresIn = 900, port = 0 }) {
  if (typeof secret !== "string" || secret.length < 32 ||
      !Number.isSafeInteger(expiresIn) || expiresIn <= 0) throw new Error("Invalid session settings");
  const db = new DatabaseSync(file);
  let handler;
  const endpoints = new Set(["POST /api/auth/sign-in/email", "POST /api/auth/sign-out", "GET /api/auth/get-session"]);
  const server = createServer((req, res) => {
    if (!handler || !endpoints.has(req.method + " " + req.url) ||
        req.headers.origin !== "http://127.0.0.1:" + server.address().port ||
        req.headers.host !== "127.0.0.1:" + server.address().port ||
        (req.method === "POST" && req.headers["content-type"] !== "application/json")) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader("cache-control", "no-store");
    handler(req, res).catch(() => res.writeHead(500).end());
  });
  async function close() {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
  try {
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    const baseURL = "http://127.0.0.1:" + server.address().port;
    const options = {
      database: db, baseURL, secret, telemetry: { enabled: false },
      emailAndPassword: { enabled: true, autoSignIn: false },
      session: { expiresIn, disableSessionRefresh: true, cookieCache: { enabled: false } },
      rateLimit: { enabled: true },
      logger: { disabled: true },
    };
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON");
    const migrations = await getMigrations(options);
    await migrations.runMigrations();
    const auth = betterAuth(options);
    db.exec(`
      CREATE TABLE IF NOT EXISTS operator_grants(
        user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK(role IN ('reviewer','approver','disabled'))
      );
      CREATE TRIGGER IF NOT EXISTS invalidate_sessions AFTER UPDATE OF role ON operator_grants
        WHEN OLD.role <> NEW.role
        BEGIN DELETE FROM "session" WHERE userId = NEW.user_id; END;
      CREATE TRIGGER IF NOT EXISTS revoke_on_remove AFTER DELETE ON operator_grants
        BEGIN DELETE FROM "session" WHERE userId = OLD.user_id; END;
    `);
    const actor = `SELECT s.id AS sessionId, s.userId AS operatorId, g.role, s.expiresAt AS expiry
      FROM "session" s JOIN operator_grants g ON s.userId = g.user_id
      WHERE g.role <> 'disabled' AND `;
    const byToken = db.prepare(actor + "s.token = ?");
    const byId = db.prepare(actor + "s.id = ?");
    const current = row => row && Date.parse(row.expiry) > Date.now()
      ? { sessionId: row.sessionId, operatorId: row.operatorId, role: row.role } : null;
    function setRole(userId, role) {
      const result = db.prepare(`
        INSERT INTO operator_grants VALUES (?, ?)
        ON CONFLICT(user_id) DO UPDATE SET role = excluded.role
      `).run(userId, role);
      if (result.changes !== 1) throw new Error("Role change failed");
    }
    handler = toNodeHandler(auth);
    return {
      baseURL, close, setRole,
      async provision({ name, email, password, role }) {
        const { user } = await auth.api.signUpEmail({ body: { name, email, password } });
        setRole(user.id, role);
        return user.id;
      },
      revoke(sessionId) {
        return db.prepare('DELETE FROM "session" WHERE id = ?').run(sessionId).changes === 1;
      },
      resolveOperator(token) { return current(byToken.get(token)); },
      isSessionActive({ sessionId, operatorId, role }) {
        const live = current(byId.get(sessionId));
        return !!live && live.operatorId === operatorId && live.role === role;
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

// Server-to-server example. Return the credential to the caller in memory.
// Never print the response, session cookie or bearer token.
export async function signIn(baseURL, { email, password }) {
  const response = await fetch(baseURL + "/api/auth/sign-in/email", {
    method: "POST", headers: { origin: baseURL, "content-type": "application/json" }, redirect: "error",
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) throw new Error("Login denied (" + response.status + ")");
  const cookie = response.headers.get("set-cookie").split(";")[0];
  const { token } = await response.json();
  const session = await fetch(baseURL + "/api/auth/get-session", { headers: { cookie, origin: baseURL }, redirect: "error" });
  const verified = await session.json();
  if (!session.ok || !verified?.session?.id || !token) throw new Error("Session unavailable");
  return {
    token, sessionId: verified.session.id, expiresAt: Date.parse(verified.session.expiresAt),
    async signOut() {
      const result = await fetch(baseURL + "/api/auth/sign-out", {
        method: "POST", headers: { cookie, origin: baseURL, "content-type": "application/json" }, body: "{}", redirect: "error",
      });
      if (!result.ok) throw new Error("Sign-out failed");
    },
  };
}
