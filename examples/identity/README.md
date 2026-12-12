# Operator sign-in and payment recovery

This loopback example connects [Better Auth](https://www.better-auth.com/docs/concepts/session-management) to the SQLite review API. The core package has no authentication dependency. Use Node.js 24.15 or newer. From the checkout root run

```sh
npm ci --ignore-scripts --prefix examples/identity
node examples/identity/verify.mjs
```

The runner creates two temporary accounts, checks an incorrect password, signs in over HTTP, verifies the signed session cookie and uses the session token to call the review host. It simulates an interruption before capture and advances only the age of the job. Authentication, expiry, logout, revocation, role changes and review requests use the running services and wall time. The default payment provider is an in-memory fixture.

For an opt-in [Stripe sandbox](https://docs.stripe.com/testing) run, inject a test key as `STRIPE_SANDBOX_KEY` from the host's secret store and run `node examples/identity/verify.mjs --stripe`. The runner requires a test key and never falls back to synthetic responses. It creates five USD 2.00 manual authorizations using a test PaymentMethod. Each run uses a fresh scope unless you set `VC_STRIPE_SCOPE` to 32 lowercase hexadecimal characters. Save the output privately. It includes test object and request IDs. Investigate partial runs in Stripe before starting a new scope.

| Change after approval | Expected on replay |
| --- | --- |
| Switch approver role, restore it and restart the review host | 403 |
| Wait for the four-second sign-in to expire while the approval is still fresh | 403 |
| Revoke the approver session on the server | 403 |
| Sign out the reviewer | 403 |
| Revoke the approver while the provider lookup returns | 403 after one GET |

For each case the runner checks zero capture requests on denial, the uncaptured provider balance and the original attempt. It retries the stale approval after a new sign-in, requires a fresh review in the test flow, obtains a new approval and verifies exactly one capture. A final replay must fail. In Stripe mode the runner independently checks the PaymentIntent and charges. Only the optional Stripe command sends payment requests.

## Connect an application

Create the directory and host as shown in the [main README](../../README.md#operator-access-and-cli-migration). Use a unique private path per security scope and a persistent random secret of at least 32 bytes. Secure both database files and their journals. The identity store includes password hashes and bearer sessions. Never expose either database to operators.

```js
import { signIn } from "./examples/identity/directory.mjs";

// Trusted provisioning only. Create two distinct principals, one per role.
const reviewerId = await directory.provision({ ...reviewerAccount, role: "reviewer" });
const approverId = await directory.provision({ ...approverAccount, role: "approver" });

// Each operator signs in independently with their own email and password.
const login = await signIn(directory.baseURL, { email, password });
// Pass login.token in memory as the review credential. Never log it.
await login.signOut();                    // current user
directory.revoke(otherSessionId);         // administrator, one session
directory.setRole(approverId, "disabled"); // administrator, all sessions

await host.close();
await directory.close();
```

Only sign-in, session inspection and sign-out are exposed on the identity HTTP port. Administrative methods are server-only. The example uses a fixed 15-minute session lifetime, no refresh and no cookie cache. A role change deletes all sessions for that user in the same SQLite transaction. The review service checks current database records by opaque token and non-secret session ID. It stores only the session ID and a SHA-256 digest of the approval value in the work database.

An approval selects one exact negative provider lookup and the approver's session. It expires at the earlier of 120 seconds after issue or 300 seconds after review. The reviewer must remain authorized as well. The service checks both sessions before lookup, again before reserving a new attempt and immediately before dispatch. The reservation consumes the approval within the writer transaction. The Stripe adapter also invokes `authorizeSend()` after its last asynchronous read and immediately before starting the capture request. Custom adapters must do the same.

Revocation cannot cancel an HTTP request already in flight. A reservation is evidence of intent to send. It does not establish that a capture occurred. If permission disappears after reservation or the outcome is uncertain, leave the job pending and reconcile provider records. Never reset attempts or blindly replay a payment.

These endpoints are for trusted local testing. A production integration needs authenticated transport, protected provisioning and session administration, per-scope authorization, monitoring and independent provider reconciliation. This example does not deploy an identity service or connect to an existing organization directory.
