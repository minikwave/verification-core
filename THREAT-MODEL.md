# Threat Model — verification-core

This document was added as part of the GitHub Secure Open Source Fund security
hardening work. It records the trust boundaries, the threats the library is meant
to resist, and what is explicitly out of scope. The library never moves funds; the
harm it prevents is an agent acting (or paying again) on evidence it should not trust.
See `SECURITY.md` for reporting and `GOVERNANCE.md` for who decides changes.


**Asset protected:** the agent's decision to continue (`mayContinue`) and the integrity of the evidence ledger. The library never moves funds; the harm it prevents is an agent acting (or paying again) on evidence it should not trust.

**Trust boundaries**
1. Agent / tool output → library: always untrusted.
2. Receipt and payment records → library: must be authenticated by the host **independently** (separate trust boundaries); the library does not perform cryptographic receipt verification (stated in SECURITY.md).
3. Host application state (expected transaction ID, amount, currency, clock) → library: trusted input supplied by the caller.
4. SQLite ledger file → library: trusted local storage; same protection as application data.
5. Distribution (GitHub release / npm tarball) → consumer: integrity via SHA-256 digests today; provenance to be added.

| # | Threat | Example | Current mitigation | Planned (program) |
|---|---|---|---|---|
| T1 | Missing/forged amount | Receipt omits amount; attacker supplies one | `receipt-only` vs `receipt-or-payment` policies; conflicting amount fails both; amounts are strings | Negative vectors for numeric coercion |
| T2 | Receipt replay / double use | Same receipt claimed by order-2 | Ledger returns `duplicateEvidence`; `first-use` vs `retry` split | Fuzz concurrent claims on SQLite |
| T3 | Stale evidence | Old receipt accepted after window | `maxAgeMs` + trusted clock → `staleEvidence` | Document clock-source requirements |
| T4 | Identity mismatch | Payment for cap-B or EUR used for cap-A/USD | ID + currency checked on every supplied record | Extra binding cases |
| T5 | Crash mid-work → double dispatch | Provider call after crash | Dispatch marker committed before `execute`; lookup-only on timeout | Recovery fuzz tests |
| T6 | Malicious SQL in local handler | Handler escapes its table | Native SQLite authorizer required; unsupported runtimes rejected | CodeQL + authorizer tests |
| T7 | Supply-chain tampering | Altered tarball | SHA-256 digests, offline pinned install | SLSA provenance, npm `--provenance`, Scorecard |
| T8 | Secrets/PII leak via issues | Real receipts posted | SECURITY.md: synthetic data only, private reporting | Secret scanning + push protection |

**Out of scope:** payment execution, key custody, access control, external fact establishment. `REVIEW` is never permission to execute.
