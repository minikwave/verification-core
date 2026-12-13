"""Run both policies with a trusted local adapter. Use only synthetic inputs."""
import argparse
import json
from pathlib import Path
import subprocess
import sys

KIT = Path(__file__).resolve().parents[1] / "conformance" / "post-capture-v1"
sys.path.insert(0, str(KIT))
from review_pair import POLICIES, review


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path, help="New directory for both full reports and pair.json")
    parser.add_argument("command", nargs=argparse.REMAINDER, help="-- trusted-command [arguments...]")
    args = parser.parse_args()
    if len(args.command) < 2 or args.command[0] != "--":
        parser.error("pass a trusted adapter command after --")
    try:
        args.output.mkdir()
    except OSError:
        parser.error("choose a new directory under an existing writable parent")
    reports = []
    try:
        for policy in POLICIES:
            path = args.output / (policy + ".json")
            reports.append(path)
            command = [sys.executable, "-I", "-B", str(KIT / "check.py"), "--suite", "all",
                       "--policy", policy, "--report", str(path), *args.command]
            # Case differences must not suppress the other policy.
            code = subprocess.run(command).returncode
            if code not in (0, 1):
                raise ValueError("runner failed")
        summary = review(*reports)
        with (args.output / "pair.json").open("x", encoding="utf-8", newline="\n") as f:
            json.dump(summary, f, sort_keys=True, allow_nan=False)
            f.write("\n")
    except (OSError, ValueError, TypeError, RecursionError, KeyError):
        print("Incomplete run. Discard partial reports and check the runner and destination.", file=sys.stderr)
        return 2
    for row in summary["reports"]:
        print(row["policy"], f'{row["passed"]}/{row["total"]}')
        if row["failures"]:
            first = row["failures"][0]
            print("First failing fixture", first["profile"], first["id"], first["status"])
    return int(not summary["passed"])


if __name__ == "__main__":
    sys.exit(main())
