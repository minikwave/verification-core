// Synthetic provider contract for the loopback integration test only.
async function request(id, attempt, method) {
  const response = await fetch(process.env.TEST_PROVIDER + "/" + encodeURIComponent(id), {
    method, signal: AbortSignal.timeout(15000),
    headers: { "idempotency-key": id, "x-attempt": String(attempt) },
  });
  if (!response.ok) throw new Error("Provider unavailable");
  return response.json();
}
export const lookup = (id, attempt) => request(id, attempt, "GET");
export const executeOnce = (id, attempt) => request(id, attempt, "POST");
