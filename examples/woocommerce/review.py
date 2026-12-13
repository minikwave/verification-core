"""Reviewer stage only. Rebuild the pair from original bytes before counting."""
from collections import Counter
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path("exchange").resolve()))
from audit import audit
from exchange import POLICIES, parse, read, require, rows


def load_unique(path):
    result = {}
    for line in read(Path(path)).splitlines():
        row = parse(line)
        require(row["id"] not in result)
        result[row["id"]] = row
    return result


def classify(paths, answers):
    if "unmapped" in paths:
        return "unmapped"
    return "same" if all((p == "completed") == a["mayContinue"]
                         for p, a in zip(paths, answers)) else "diff"


def main():
    summary, _ = audit(Path("batch"), Path("answers.jsonl"), Path("scores"))
    require(summary["passed"])
    _, lookup = rows(read(Path("batch/round.txt")).decode("ascii"))
    traces = load_unique("traces.jsonl")
    replies = load_unique("answers.jsonl")
    require(traces.keys() == replies.keys() == lookup.keys())
    detail = []
    for policy in POLICIES:
        counts, raw, mapped = Counter(), Counter(), Counter()
        for token, (name, capture, label) in lookup.items():
            if name != policy:
                continue
            pairs = traces[token]["paths"]
            reply = replies[token]["decision"]
            decisions = reply.get("attempts", [reply])
            require(len(pairs) == len(decisions))
            for pair, item in zip(pairs, decisions):
                require(type(pair) is list and len(pair) == 2)
                before, after = pair
                require(all(p in ("completed", "held", "unmapped") for p in pair))
                if before != after:
                    require(policy == "receipt-or-payment" and before == "unmapped")
                require(not item["mayContinue"] or after == "completed")
                counts["steps"] += 1
                counts["native"] += before != "unmapped"
                counts["php"] += after != "unmapped"
                counts["fallback"] += before != after
                counts["veto"] += after == "held"
                counts["extra"] += after == "completed" and not item["mayContinue"]
            a, b = (classify([p[i] for p in pairs], decisions) for i in (0, 1))
            raw[a] += 1
            mapped[b] += 1
            detail.append(dict(policy=policy, case=label, original=a, routed=b, steps=pairs,
                               final=decisions))
            flags = {"completed": "C", "held": "H", "unmapped": "-"}
            seq = ["".join(flags[p[i]] for p in pairs) for i in (0, 1)]
            final = "".join("Y" if step["mayContinue"] else "N" for step in decisions)
            codes = {"first-use": "F", "retry": "T", "rejected": "R", None: "-"}
            use = "".join(codes[step.get("use")] for step in decisions)
            print("WOO CASE", policy, label, *seq, final, use)
        require(sum(raw.values()) == 52 and counts["steps"] == 75)
        require(counts["native"] > 0 and counts["extra"] > 0 and counts["veto"] > 0)
        require((counts["fallback"] > 0) == (policy == "receipt-or-payment"))
        for tag, group in (("RAW", raw), ("ROUTED", mapped)):
            print("WOO", tag, policy, "same", group["same"], "different", group["diff"],
                  "unmapped", group["unmapped"])
        print("WOO STEPS", policy, "total", counts["steps"], "php", counts["php"],
              "supplemented", counts["fallback"], "held", counts["veto"], "extraStops", counts["extra"])
        print("WOO FULL", policy, "52/52")
    with Path("audit.json").open("x") as out:
        json.dump(summary, out, sort_keys=True)
    with Path("review.json").open("x") as out:
        json.dump(dict(audit=summary, cases=detail), out, sort_keys=True)
    print("WOO REQUESTS", summary["requests_sha256"])
    print("WOO RESPONSES", summary["responses_sha256"])
    print("WOO PASS 104 cases, 150 decisions, original bytes rescored")


if __name__ == "__main__":
    main()
