"""Check both full policy reports offline. Never run the submitted adapter."""
import argparse
import json
from pathlib import Path
import sys

# Isolated Python omits the script directory. Resolve the helper from the
# installed kit, independent of the working directory and the report paths.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from compare_reports import FILES, digest, read_report

POLICIES = ("receipt-only", "receipt-or-payment")


def review(strict, supplemental):
    reports = []
    for policy, path in zip(POLICIES, [strict, supplemental]):
        cases = read_report(path, policy)
        failures = [{"profile": scope, "id": case, "status": status}
                    for (scope, case), status in cases.items() if status != "pass"]
        reports.append({"policy": policy, "total": len(cases), "passed": len(cases)-len(failures),
                        "failures": failures})
    return {"schema": "verification-core.policy-pair.v1",
            "runner_sha256": digest("check.py"), "policy_sha256": digest("policy-overrides.json"),
            "fixtures": {name: digest(name) for name in FILES},
            "reports": reports, "passed": all(not r["failures"] for r in reports)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("strict", type=Path, help="receipt-only report")
    parser.add_argument("supplemental", type=Path, help="receipt-or-payment report")
    args = parser.parse_args()
    try:
        result = review(args.strict, args.supplemental)
    except (OSError, ValueError, TypeError, RecursionError, KeyError):
        print("Invalid report pair. Check order, completeness and fixture revision.", file=sys.stderr)
        return 2
    print(json.dumps(result, sort_keys=True))
    return int(not result["passed"])


if __name__ == "__main__":
    sys.exit(main())
