import { pathToFileURL } from "node:url";
// Optional Linux runner. No stored profile, interactive fallback or CLI output in logs.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandbox } from "./run.mjs";

export function temporary(email) {
  if (process.argv[2] !== "--temporary" || !/^[^@\s]+@[^@\s]+$/.test(email)) throw Error("opt-in");
  const home = mkdtempSync(join(tmpdir(), "stripe-"));
  try {
    const result = spawnSync("/usr/local/bin/stripe",
      ["sandboxes", "create", "--email", email, "--non-interactive", "--color", "off",
        "--config", join(home, "config.toml"), "--log-level", "debug"],
      { encoding: "utf8", timeout: 60000, killSignal: "SIGKILL", cwd: home,
        env: { HOME: home, XDG_CONFIG_HOME: home, STRIPE_CLI_TELEMETRY_OPTOUT: "1" } });
    const key = result.stdout?.match(/"secret_key"\s*:\s*"((?:sk|rk|rkcs)_test_[a-zA-Z0-9]+)"/)?.[1];
    if (result.status !== 0 || !key) {
      const detail = result.stderr + "\n" + result.stdout;
      console.error("STRIPE_PROVISION_FAIL", detail.match(/server returned (\d{3})/)?.[1] ??
        (result.error?.code === "ETIMEDOUT" ? "timeout" : "unavailable"));
      throw Error("provision");
    }
    return key;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) try {
  const key = temporary(process.argv[3]);
  console.log("STRIPE_TEMPORARY_READY");
  await sandbox(key);
} catch (e) {
  console.error("STRIPE_REFUND_FAIL", /^Stripe [a-z]+ HTTP \d{3}$/.test(e.message) ? e.message : "incomplete");
  process.exitCode = 1;
}
