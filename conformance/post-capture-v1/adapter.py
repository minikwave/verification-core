"""Standalone synthetic post-capture adapter. Each stdin document owns its ledger."""
import json
import os
import re
import sys


def identifier(value):
    return isinstance(value, str) and bool(value.strip())


def millis(value):
    return type(value) in (int, float) and 0 <= value < 2**53 and int(value) == value


def decide(data, policy, claims, owners, context=None):
    errors = set()
    records = [data[key] if isinstance(data[key], dict) else {}
               for key in ("receipt", "payment") if data.get(key) is not None]
    if not isinstance(data.get("receipt"), dict):
        errors.add("receipt")
    receipt, payment = (data.get(k) if isinstance(data.get(k), dict) else {}
                        for k in ("receipt", "payment"))
    amounts = [receipt.get("amountMinor"), receipt.get("capturedAmountMinor")]
    if policy == "receipt-or-payment":
        amounts.append(payment.get("amountMinor"))
    expected = data.get("expectedAmountMinor")
    actual = next((a for a in amounts if a is not None), None)
    if not isinstance(expected, str) or not re.fullmatch(r"0|[1-9][0-9]*", expected) or actual != expected:
        errors.add("amount")

    def supplied(*fields):
        return any(field in record for record in records for field in fields)

    reuse = context is not None or supplied("issuedAtMs", "evidenceId")
    tid = data.get("expectedTransactionId")
    if reuse or "expectedTransactionId" in data or supplied("currency", "transactionId"):
        if not identifier(tid) or any(r.get("transactionId") != tid for r in records):
            errors.add("transactionId")
        if any(r.get("currency") != "USD" for r in records):
            errors.add("currency")
    if not reuse:
        return dict(mayContinue=not errors, failedChecks=sorted(errors))

    ctx = context or {}
    op, now, ttl = (ctx.get(k) for k in ("operationId", "nowMs", "maxAgeMs"))
    if not (identifier(op) and millis(now) and millis(ttl)):
        errors.add("useContext")
    ids, identity = set(), []
    for record in records:
        key, issued = record.get("evidenceId"), record.get("issuedAtMs")
        if not identifier(key) or key in ids:
            errors.add("evidenceId")
        else:
            ids.add(key)
        if "useContext" in errors:
            continue
        if not millis(issued):
            errors.add("issuedAtMs")
        elif issued > now:
            errors.add("futureEvidence")
        elif now - issued > ttl:
            errors.add("staleEvidence")
        else:
            identity.append((key, int(issued)))

    # Validate every record before reserving any identifier.
    use = "rejected"
    if not errors:
        signature = (tid, expected, policy, identity, json.dumps(amounts, sort_keys=True))
        if any(owners.get(key, op) != op for key in ids):
            errors.add("duplicateEvidence")
        elif op in claims:
            if claims[op] == signature:
                use = "retry"
            else:
                errors.add("retryConflict")
        else:
            claims[op] = signature
            owners.update(dict.fromkeys(ids, op))
            use = "first-use"
    return dict(mayContinue=not errors, failedChecks=sorted(errors), use=use)


def run(request, policy):
    if policy not in ("receipt-only", "receipt-or-payment"):
        raise ValueError("unknown policy")
    if isinstance(request.get("attempts"), list):
        claims, owners = {}, {}
        return {"attempts": [decide(row["capture"], policy, claims, owners, row)
                             for row in request["attempts"]]}
    return decide(request, policy, {}, {})


if __name__ == "__main__":
    try:
        print(json.dumps(run(json.load(sys.stdin), os.getenv(
            "VERIFICATION_CORE_CAPTURE_POLICY", "receipt-or-payment"))))
    except (ValueError, TypeError, AttributeError, KeyError, RecursionError):
        sys.exit("invalid adapter input or policy")
