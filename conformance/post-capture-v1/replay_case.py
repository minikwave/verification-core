"""Replay one local synthetic fixture with an explicitly supplied adapter."""
import argparse
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

# Isolated Python excludes the script's own directory. Only look up helpers
# next to this trusted runner, never in a contributor's report directory.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from check import run_suite
from compare_reports import FILES, ROOT, read_report


def select(policy, case_id, report):
    if report:
        results = read_report(report, policy)
        failures = [key for key, status in results.items() if status != "pass"]
        if not failures:
            raise ValueError("no failed cases")
        profile, case_id = failures[0]
    else:
        profile = None
    choices = []
    for filename in FILES:
        suite = json.loads((ROOT / filename).read_bytes())
        if profile and suite["profile"] != profile:
            continue
        for case in suite["cases"]:
            if case["id"] == case_id:
                choices.append((suite["profile"], case))
    if len(choices) != 1:
        raise ValueError("unknown or ambiguous case")
    return choices[0]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--policy", required=True, choices=("receipt-only", "receipt-or-payment"))
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--case", help="Unique local case ID")
    group.add_argument("--from-report", type=Path, help="First failure from a complete report")
    # Keep flags in the adapter command separate from report selection.
    if "--" not in sys.argv[1:]:
        if sys.argv[1:] in (["-h"], ["--help"]):
            parser.print_help()
            return 0
        parser.error("pass a trusted adapter command after --")
    sep = sys.argv.index("--", 1)
    args = parser.parse_args(sys.argv[1:sep])
    command = sys.argv[sep+1:]
    if not command:
        parser.error("missing adapter command")
    try:
        profile, case = select(args.policy, args.case, args.from_report)
    except (ValueError, OSError, KeyError, TypeError, RecursionError):
        print("Select a known case or a complete, compatible report with failures.", file=sys.stderr)
        return 2
    # Preserve the fixture's entire attempts array. Never use a command or input
    # supplied by the report. The normal runner evaluates policy overrides.
    try:
        with TemporaryDirectory() as directory:
            path = Path(directory).resolve() / "single.json"
            path.write_text(json.dumps({"profile": profile, "cases": [case]}), encoding="utf-8")
            print("CASE", profile, case["id"], args.policy, flush=True)
            summary = run_suite(command, args.policy, path)
    except OSError:
        print("Could not prepare the local fixture.", file=sys.stderr)
        return 2
    return int(summary["passed"] != 1 or summary["total"] != 1)


if __name__ == "__main__":
    sys.exit(main())
