"""Audit a saved exchange against raw replies, optionally comparing a second round."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from exchange import FILES, HERE, KIT, POLICIES, collect, digest, encoded, parse, read, require, rows, sha
from check import matches
from compare_reports import read_report


def differences(left, right):
    """Report only closed field names and 1-based attempt positions."""
    changed = []
    for number, (a, b) in enumerate(zip(left.get("attempts", [left]), right.get("attempts", [right])), 1):
        fields = []
        if a["mayContinue"] != b["mayContinue"]:
            fields.append("gate")
        if sorted(a["failedChecks"]) != sorted(b["failedChecks"]):
            fields.append("checks")
        if a.get("use") != b.get("use"):
            fields.append("use")
        if fields:
            changed.append({"step": number, "fields": fields})
    return changed


def audit(folder, responses, results):
    requests, lookup = rows(read(folder / "round.txt").decode("ascii"))
    require(read(folder / "send" / "requests.jsonl") == requests)
    contract = read(HERE / "CONTRACT.md")
    require(read(folder / "send" / "CONTRACT.md") == contract)
    raw = read(responses)
    decisions = collect(raw, lookup)
    pair = read(results / "pair.json")
    receipt = {"schema": "verification-core.exchange.v1", "requests_sha256": sha(requests),
               "responses_sha256": sha(raw), "contract_sha256": sha(contract),
               "pair_sha256": sha(pair), "count": len(decisions)}
    require(encoded(parse(read(results / "exchange.json"))) == encoded(receipt))
    overrides = parse(read(KIT / "policy-overrides.json"))
    summaries, scores, observed = [], [], {}
    for policy in POLICIES:
        saved = read_report(results / (policy + ".json"), policy)
        failures, diagnostics = [], []
        for name in FILES:
            suite = parse(read(KIT / name))
            for case in suite["cases"]:
                key = (policy, suite["profile"], case["id"])
                actual = decisions[sha(encoded([policy, case["input"]]))]
                observed[key] = actual
                target = overrides[policy].get(case["id"], case["expected"])
                passed = matches(actual, target)
                require(saved[key[1:]] == ("pass" if passed else "mismatch"))
                if not passed:
                    label = {"profile": key[1], "id": key[2]}
                    failures.append(dict(label, status="mismatch"))
                    diagnostics.append(dict(label, differences=differences(actual, target)))
        summaries.append({"policy": policy, "total": len(saved), "passed": len(saved)-len(failures),
                          "failures": failures})
        scores.append({"policy": policy, "passed": len(saved)-len(failures), "total": len(saved),
                       "mismatches": diagnostics})
    expected = {"schema": "verification-core.policy-pair.v1", "runner_sha256": digest("check.py"),
                "policy_sha256": digest("policy-overrides.json"), "reports": summaries,
                "fixtures": {name: digest(name) for name in FILES},
                "passed": all(not row["failures"] for row in summaries)}
    require(encoded(parse(pair)) == encoded(expected))
    return {"requests_sha256": receipt["requests_sha256"], "responses_sha256": receipt["responses_sha256"],
            "runner_sha256": expected["runner_sha256"], "passed": expected["passed"], "scores": scores}, observed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("round", type=Path)
    parser.add_argument("responses", type=Path)
    parser.add_argument("results", type=Path)
    parser.add_argument("--other", type=Path, nargs=3, metavar=("ROUND", "RESPONSES", "RESULTS"))
    parser.add_argument("--out", type=Path, help="New file for the redacted audit")
    args = parser.parse_args()
    try:
        first, left = audit(args.round, args.responses, args.results)
        report = {"schema": "verification-core.exchange-audit.v1", "runs": [first],
                  "all_passed": first["passed"], "independent_operators_verified": False}
        if args.other:
            second, right = audit(*args.other)
            require(first["requests_sha256"] != second["requests_sha256"])
            require(left.keys() == right.keys())
            changed = []
            for key, value in left.items():
                diff = differences(value, right[key])
                if diff:
                    changed.append({"policy": key[0], "profile": key[1], "id": key[2], "differences": diff})
            report["runs"].append(second)
            report.update(all_passed=first["passed"] and second["passed"],
                          same_decisions=not changed, changed=changed)
        body = encoded(report) + b"\n"
        if args.out:
            with args.out.open("xb") as f:
                f.write(body)
        else:
            sys.stdout.buffer.write(body)
        return int(not report["all_passed"])
    except (OSError, KeyError, ValueError, TypeError, RecursionError):
        print("Audit rejected. Check the original response bytes, saved reports, distinct rounds and output path.",
              file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
