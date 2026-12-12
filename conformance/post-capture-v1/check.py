"""Run an external adapter on each post-capture-v1 fixture (Python 3.8+)."""
import argparse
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
            and sorted(actual["failedChecks"]) == expected["failedChecks"]
            and ("use" not in expected or actual.get("use") == expected["use"]))


def main(command, policy="receipt-or-payment", suite_file="cases.json"):
    if not command:
        print("Usage: python check.py [--suite SUITE] [--policy POLICY] -- COMMAND [ARG ...]", file=sys.stderr)
        return 2
    suite = json.loads(Path(__file__).with_name(suite_file).read_text(encoding="utf-8"))
    overrides = json.loads(Path(__file__).with_name("policy-overrides.json").read_text(encoding="utf-8"))[policy]
    environment = dict(os.environ, VERIFICATION_CORE_CAPTURE_POLICY=policy)
    failures = 0
    for case in suite["cases"]:
        try:
            result = subprocess.run(
                command,
                env=environment,
                input=json.dumps(case["input"]),
                capture_output=True,
                encoding="utf-8",
                timeout=15,
                check=True,
            )
            decision = json.loads(result.stdout)
            expected = overrides.get(case["id"], case["expected"])
            if not matches(decision, expected):
                raise ValueError(f"expected {expected!r}, got {decision!r}")
        except (OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError) as error:
            print(f"FAIL {case['id']}: {error}", file=sys.stderr)
            failures += 1
    total = len(suite["cases"])
    label = suite["profile"] if policy == "receipt-or-payment" else f"{suite['profile']} ({policy})"
    print(f"{label}: {total - failures}/{total} passed")
    return int(failures > 0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--policy", choices=("receipt-or-payment", "receipt-only"), default="receipt-or-payment")
    parser.add_argument("--suite", choices=("original", "binding", "reuse", "all"), default="original")
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    files = {"original": "cases.json", "binding": "binding-cases.json", "reuse": "reuse-cases.json"}
    selected = files.values() if args.suite == "all" else [files[args.suite]]
    sys.exit(max(main(command, args.policy, path) for path in selected))
