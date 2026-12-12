"""Run an external adapter on each post-capture-v1 fixture (Python 3.8+)."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys


def matches(actual, expected):
    if not isinstance(actual, dict):
        return False
    if "attempts" in expected:
        attempts = actual.get("attempts")
        return (isinstance(attempts, list) and len(attempts) == len(expected["attempts"])
                and all(matches(a, e) for a, e in zip(attempts, expected["attempts"])))
    # JSON numbers and booleans must stay distinct in every language.
    return (actual.get("mayContinue") is expected["mayContinue"]
            and isinstance(actual.get("failedChecks"), list)
            and all(isinstance(key, str) for key in actual["failedChecks"])
            and sorted(actual["failedChecks"]) == expected["failedChecks"]
            and ("use" not in expected or actual.get("use") == expected["use"]))


def run_suite(command, policy, suite_file):
    root = Path(__file__).parent
    source = (root / suite_file).read_bytes()
    policy_source = (root / "policy-overrides.json").read_bytes()
    suite = json.loads(source)
    overrides = json.loads(policy_source)[policy]
    env = dict(os.environ, VERIFICATION_CORE_CAPTURE_POLICY=policy)
    outcomes = []
    for case in suite["cases"]:
        try:
            proc = subprocess.run(
                command, env=env, input=json.dumps(case["input"]).encode("utf-8"),
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=15, check=True,
            )
            decision = json.loads(proc.stdout.decode("utf-8"))
            expected = overrides.get(case["id"], case["expected"])
            status = "pass" if matches(decision, expected) else "mismatch"
        except subprocess.TimeoutExpired:
            status = "timeout"
        except (OSError, subprocess.CalledProcessError):
            status = "adapter_error"
        except (ValueError, TypeError, RecursionError):
            status = "invalid_response"
        # Report only fixture-owned IDs and fixed codes, even on adapter failures.
        if status != "pass":
            print(f"FAIL {case['id']}: {status}", file=sys.stderr)
        outcomes.append({"id": case["id"], "status": status})
    total = len(outcomes)
    passed = sum(item["status"] == "pass" for item in outcomes)
    label = suite["profile"] if policy == "receipt-or-payment" else f"{suite['profile']} ({policy})"
    print(f"{label}: {passed}/{total} passed")
    return {"profile": suite["profile"], "fixture_sha256": hashlib.sha256(source).hexdigest(),
            "policy_sha256": hashlib.sha256(policy_source).hexdigest(),
            "total": total, "passed": passed, "cases": outcomes}


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--policy", choices=("receipt-or-payment", "receipt-only"), default="receipt-or-payment")
    parser.add_argument("--suite", choices=("original", "binding", "reuse", "all"), default="original")
    parser.add_argument("--report", type=Path, help="Write a new shareable JSON file without adapter data")
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        parser.error("pass an adapter command after --")
    if args.report and args.report.exists():
        parser.error("choose a new report path")
    files = {"original": "cases.json", "binding": "binding-cases.json", "reuse": "reuse-cases.json"}
    selected = files.values() if args.suite == "all" else [files[args.suite]]
    suites = [run_suite(command, args.policy, path) for path in selected]
    passed = sum(s["passed"] for s in suites)
    total = sum(s["total"] for s in suites)
    if args.report:
        report = {"schema": "verification-core.conformance.v1", "policy": args.policy,
                  "runner_sha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                  "total": total, "passed": passed, "failed": total - passed, "suites": suites}
        try:
            with args.report.open("x", encoding="utf-8") as f:
                json.dump(report, f, indent=2, allow_nan=False)
                f.write("\n")
        except OSError:
            parser.error("report not written, choose a new writable path")
    return int(passed != total)


if __name__ == "__main__":
    sys.exit(run())
