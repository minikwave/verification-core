"""Input-only WooCommerce IPN experiment. No fixture, scoring or library imports."""
import json
from pathlib import Path
import re
import subprocess
import sys

HERE = Path(__file__).resolve().parent
STRICT = "receipt-only"
SUPPLEMENT = "receipt-or-payment"


def minor(s):
    return isinstance(s, str) and re.fullmatch(r"0|[1-9][0-9]*", s) is not None


def dollars(s):
    digits = s.zfill(3)
    return digits[:-2] + "." + digits[-2:]


def nonempty(s):
    return isinstance(s, str) and bool(s.strip())


def milliseconds(x):
    return type(x) is int and 0 <= x <= 9007199254740991


def notify(total, gross, currency, txn, receiver="merchant@example.invalid", key="synthetic-order"):
    payload = dict(total=dollars(total), gross=dollars(gross), currency=currency,
                   txn=txn, receiver=receiver, key=key)
    child = subprocess.run(["php", "-n", "-d", "allow_url_fopen=0", str(HERE / "gateway.php")], input=json.dumps(payload),
                           text=True, capture_output=True, timeout=10, check=True)
    if child.stderr:
        raise RuntimeError("PHP diagnostic")
    result = json.loads(child.stdout)
    if result["outcome"] not in ("completed", "held", "not-processed"):
        raise RuntimeError("Unexpected order outcome")
    return result


def ipn(receipt, expected, amount, bound, **options):
    # A supplemental amount alone cannot create a missing notification.
    if receipt is None or not minor(amount):
        return "unmapped"
    currency = receipt.get("currency") if bound else "USD"
    result = notify(expected, amount, currency or "", receipt.get("transactionId") or "", **options)
    return result["outcome"]


def evaluate(capture, policy, step, owners, uses, **options):
    receipt, payment = capture.get("receipt"), capture.get("payment")
    records = [p for p in (receipt, payment) if p is not None]
    expected = capture["expectedAmountMinor"]
    if not minor(expected):
        raise ValueError("Invalid order total")
    bound = (step is not None or "expectedTransactionId" in capture or
             any("transactionId" in p or "currency" in p for p in records))
    amount = (receipt or {}).get("amountMinor")
    if amount is None:
        amount = (receipt or {}).get("capturedAmountMinor")
    original = ipn(receipt, expected, amount, bound, **options)
    routed = original
    if amount is None and policy == SUPPLEMENT:
        amount = (payment or {}).get("amountMinor")
        routed = ipn(receipt, expected, amount, bound, **options)

    failures = set()
    if receipt is None:
        failures.add("receipt")
    if not minor(amount) or amount != expected:
        failures.add("amount")
    if bound:
        txn = capture.get("expectedTransactionId")
        if not nonempty(txn) or any(p.get("transactionId") != txn for p in records):
            failures.add("transactionId")
        if any(p.get("currency") != "USD" for p in records):
            failures.add("currency")
    # A native hold or missing completion is always a veto. Attach the gateway
    # reason only when a contract diagnostic does not already explain it.
    if routed != "completed" and not failures:
        failures.add("gateway")

    use = "rejected"
    if step is not None:
        op, now, window = (step.get(k) for k in ("operationId", "nowMs", "maxAgeMs"))
        valid = nonempty(op) and milliseconds(now) and milliseconds(window)
        if not valid:
            failures.add("useContext")
        ids = [p.get("evidenceId") for p in records]
        if not all(map(nonempty, ids)) or len(set(ids)) != len(ids):
            failures.add("evidenceId")
        for p in records:
            issued = p.get("issuedAtMs")
            if not milliseconds(issued):
                failures.add("issuedAtMs")
            elif valid and issued > now:
                failures.add("futureEvidence")
            elif valid and now - issued > window:
                failures.add("staleEvidence")
        if not failures:
            signature = json.dumps([policy, capture], sort_keys=True, separators=(",", ":"))
            if any(i in owners and owners[i] != op for i in ids):
                failures.add("duplicateEvidence")
            elif op in uses and uses[op] != signature:
                failures.add("retryConflict")
            elif op in uses:
                use = "retry"
            else:
                owners.update(dict.fromkeys(ids, op))
                uses[op] = signature
                use = "first-use"

    result = {"mayContinue": not failures, "failedChecks": sorted(failures)}
    if step is not None:
        result["use"] = use
    return result, [original, routed]


def trial(row):
    policy, value = row["policy"], row["input"]
    if policy not in (STRICT, SUPPLEMENT):
        raise ValueError("Unknown policy")
    if "attempts" not in value:
        decision, trace = evaluate(value, policy, None, {}, {})
        return decision, [trace]
    owners, uses, answers, traces = {}, {}, [], []
    for step in value["attempts"]:
        result, trace = evaluate(step["capture"], policy, step, owners, uses)
        answers.append(result)
        traces.append(trace)
    return {"attempts": answers}, traces


def controls():
    # An otherwise correct capture must be stopped by the unmodified PHP code.
    c = dict(expectedAmountMinor="701", receipt={"amountMinor": "701"})
    for field, value, outcome in (("receiver", "other@example.invalid", "held"),
                                  ("key", "other-order", "not-processed")):
        for policy in (STRICT, SUPPLEMENT):
            result, trace = evaluate(c, policy, None, {}, {}, **{field: value})
            if result != dict(mayContinue=False, failedChecks=["gateway"]) or trace[1] != outcome:
                raise RuntimeError("Gateway veto was bypassed")
    for gross, currency, visited in [("702", "USD", True), ("701", "EUR", False)]:
        if notify("701", gross, currency, "") != dict(outcome="held", amountVisited=visited):
            raise RuntimeError("Unexpected native validation path")
    print("WOO VETO PASS wrong receiver, order key, amount and currency", file=sys.stderr)


if __name__ == "__main__":
    controls()
    with Path(sys.argv[1]).open("x", encoding="utf8") as answers, Path(sys.argv[2]).open("x", encoding="utf8") as traces:
        for line in sys.stdin:
            row = json.loads(line)
            decision, trace = trial(row)
            print(json.dumps(dict(id=row["id"], policy=row["policy"], decision=decision)), file=answers)
            print(json.dumps(dict(id=row["id"], paths=trace)), file=traces)
