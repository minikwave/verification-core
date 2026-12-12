"""Audit two complete reports against this checkout. Never executes the submitted adapter."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
FILES = ("cases.json", "binding-cases.json", "reuse-cases.json")
CODES = ("pass", "timeout", "adapter_error", "invalid_response", "mismatch")
LIMIT = 128 * 1024


def require(ok):
    if not ok:
        raise ValueError("incompatible report")


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs))
    return result


def digest(name):
    return sha256((ROOT / name).read_bytes()).hexdigest()


def read_report(path, policy):
    with path.open("rb") as src:
        data = src.read(LIMIT + 1)
    require(len(data) <= LIMIT)
    doc = json.loads(data.decode("utf-8"), object_pairs_hook=unique)
    require(type(doc) is dict and set(doc) == {
        "schema", "policy", "runner_sha256", "total", "passed", "failed", "suites"})
    require(doc["schema"] == "verification-core.conformance.v1" and doc["policy"] == policy)
    require(doc["runner_sha256"] == digest("check.py"))
    require(type(doc["suites"]) is list and len(doc["suites"]) == len(FILES))
    results = {}
    for name, suite in zip(FILES, doc["suites"]):
        expected = json.loads((ROOT / name).read_bytes())
        require(type(suite) is dict and set(suite) == {
            "profile", "fixture_sha256", "policy_sha256", "total", "passed", "cases"})
        require(suite["profile"] == expected["profile"])
        require(suite["fixture_sha256"] == digest(name))
        require(suite["policy_sha256"] == digest("policy-overrides.json"))
        cases = suite["cases"]
        require(type(cases) is list and len(cases) == len(expected["cases"]))
        passed = 0
        for case, local in zip(cases, expected["cases"]):
            require(type(case) is dict and set(case) == {"id", "status"})
            require(case["id"] == local["id"] and case["status"] in CODES)
            key = (expected["profile"], local["id"])
            require(key not in results)
            results[key] = case["status"]
            passed += int(case["status"] == "pass")
        require(type(suite["total"]) is int and suite["total"] == len(cases))
        require(type(suite["passed"]) is int and suite["passed"] == passed)
    passed = sum(code == "pass" for code in results.values())
    for field, count in (("total", len(results)), ("passed", passed), ("failed", len(results)-passed)):
        require(type(doc[field]) is int and doc[field] == count)
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--policy", required=True, choices=("receipt-only", "receipt-or-payment"))
    parser.add_argument("control", type=Path)
    parser.add_argument("submission", type=Path)
    args = parser.parse_args()
    try:
        baseline = read_report(args.control, args.policy)
        require(all(code == "pass" for code in baseline.values()))
        other = read_report(args.submission, args.policy)
    except (OSError, ValueError, TypeError, RecursionError, KeyError):
        print("Invalid report, policy, local control or fixture revision", file=sys.stderr)
        return 2
    failures = [(scope, case, code) for (scope, case), code in other.items() if code != "pass"]
    for scope, case, code in failures:
        print(scope, case, code)
    print("REPLAY", args.policy, len(other) - len(failures), "/", len(other))
    return int(bool(failures))


if __name__ == "__main__":
    sys.exit(main())
