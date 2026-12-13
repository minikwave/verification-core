"""Issue blind requests and score response data in separate stages."""
from collections import Counter
import hashlib
import json
from pathlib import Path
import secrets
import sys

POLICIES = ("receipt-only", "receipt-or-payment")
EFFECTS = ("partial", "refunded", "cancelled")


def encode(x):
    return json.dumps(x, separators=(",", ":"), sort_keys=True, allow_nan=False)


def strict(items):
    if len(dict(items)) != len(items):
        raise ValueError("Duplicate key")
    return dict(items)


def load(line):
    return json.loads(line, object_pairs_hook=strict)


def issue():
    cases = load(Path("scenarios.json").read_bytes())
    assert len(set(c["id"] for c in cases)) == len(cases) == 36
    targets, requests = {}, []
    for policy in POLICIES:
        for c in cases:
            code = secrets.token_hex(24)
            requests.append(dict(id=code, policy=policy, order=c["order"], requests=c["requests"]))
            goals = c.get("supplement", c["expected"]) if policy == POLICIES[1] else c["expected"]
            left = int(c["order"]["paidMinor"])
            status = "paid" if left else "pending"
            steps = []
            for result, req in zip(goals, c["requests"], strict=True):
                if result in EFFECTS:
                    left -= int(req["amountMinor"])
                    status = result
                steps.append(dict(code=result, status=status, remainingMinor=str(left),
                                  invoked=result in EFFECTS))
            targets[code] = dict(policy=policy, case=c["id"], steps=steps)
    secrets.SystemRandom().shuffle(requests)
    with Path("requests.jsonl").open("x") as out:
        for row in requests:
            print(encode(row), file=out)
    with Path("targets.json").open("x") as out:
        print(encode(targets), file=out)


def compare(replies, targets):
    if len(replies) != len(targets):
        raise ValueError("Incomplete batch")
    seen = set()
    for line in replies:
        r = load(line)
        if set(r) != {"id", "steps"} or r["id"] in seen or r["id"] not in targets:
            raise ValueError("Unexpected row")
        goal = targets[r["id"]]
        if encode(r["steps"]) != encode(goal["steps"]):
            raise ValueError("Mismatch " + goal["policy"] + " " + goal["case"])
        seen.add(r["id"])


def review():
    original = Path("responses.jsonl").read_bytes()
    assert 0 < len(original) < 512 * 1024
    targets = load(Path("targets.json").read_bytes())
    rows = original.splitlines()
    compare(rows, targets)
    wrong = load(rows[0])
    wrong["steps"][0]["invoked"] = not wrong["steps"][0]["invoked"]
    for bad in (rows[:-1], rows[:-1]+rows[:1], [encode(wrong)]+rows[1:]):
        try:
            compare(bad, targets)
        except ValueError:
            continue
        raise AssertionError("Tampered batch passed")
    print("ADJUST NEGATIVE PASS missing, duplicate and changed invocation rejected")
    for p in POLICIES:
        subset = [v for v in targets.values() if v["policy"] == p]
        codes = Counter(s["code"] for v in subset for s in v["steps"])
        for row in subset:
            trace = " ".join(s["code"]+"/"+s["remainingMinor"] for s in row["steps"])
            print("ADJUST CASE", p, row["case"], trace)
        assert len(subset) == 36 and sum(codes.values()) == 88
        print("ADJUST PASS", p, "36/36 cases 88/88 steps", "full", codes["refunded"],
              "partial", codes["partial"], "cancel", codes["cancelled"], "retry", codes["retry"],
              "duplicate", codes["duplicateAdjustment"]+codes["duplicateEvidence"])
    print("ADJUST REQUESTS", hashlib.sha256(Path("requests.jsonl").read_bytes()).hexdigest())
    print("ADJUST RESPONSES", hashlib.sha256(original).hexdigest())
    with Path("report.json").open("x") as out:
        print(encode(list(targets.values())), file=out)


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Run without optimizations")
    {"issue":issue, "review":review}[sys.argv[1]]()
