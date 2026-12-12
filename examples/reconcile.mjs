// Loopback client. The host is the only process with database and provider access.
const [, , command, id, attempt, reference] = process.argv;
const arity = new Map([["list", 0], ["history", 1], ["check", 2], ["approve", 3], ["redeliver", 3]]);
const { REVIEW_PORT: port, REVIEW_TOKEN: token } = process.env;
if (!/^\d{1,5}$/.test(port) || !token || !arity.has(command) || process.argv.length !== 3 + arity.get(command)) {
  throw new Error("Set REVIEW_PORT and REVIEW_TOKEN. Use list | history ID | check ID ATTEMPT | approve ID ATTEMPT REF | redeliver ID ATTEMPT REF");
}
const response = await fetch("http://127.0.0.1:" + port + "/review", {
  method: "POST", redirect: "error", signal: AbortSignal.timeout(60000),
  headers: { "content-type": "application/json", authorization: "Bearer " + token },
  body: JSON.stringify({ command, id, attempt: attempt === undefined ? undefined : Number(attempt), reference,
    approvalId: command === "redeliver" ? process.env.REVIEW_APPROVAL : undefined }),
});
const output = await response.json();
console.log(JSON.stringify(output, null, 2));
if (!response.ok) process.exitCode = response.status === 403 ? 3 : 1;
else if (output.decision && output.decision !== "completed") process.exitCode = 2;
