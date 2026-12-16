"""Optional participant-side bridge for a trusted single-case command."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys


def unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("requests", type=Path)
    parser.add_argument("responses", type=Path)
    if "--" not in sys.argv[1:] or sys.argv[-1] == "--":
        parser.error("supply -- and your own trusted local command")
    sep = sys.argv.index('--', 1)
    args = parser.parse_args(sys.argv[1:sep])
    try:
        lines = []
        with args.requests.open(encoding="utf-8") as src:
            for line in src:
                row = json.loads(line, object_pairs_hook=unique)
                policy = row["policy"]
                if policy not in ("receipt-only", "receipt-or-payment"):
                    raise ValueError
                proc = subprocess.run(sys.argv[sep + 1:], input=json.dumps(row["input"]).encode("utf8"),
                                      stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True,
                                      env=dict(os.environ, VERIFICATION_CORE_CAPTURE_POLICY=policy), timeout=15)
                reply = {"id": row["id"], "policy": policy, "decision": json.loads(proc.stdout.decode("utf8"), object_pairs_hook=unique)}
                lines.append(json.dumps(reply, allow_nan=False))
        if len(lines) != 104:
            raise ValueError
        with args.responses.open("x", encoding="utf-8", newline="\n") as output:
            output.write("\n".join(lines) + "\n")
    except (OSError, ValueError, TypeError, KeyError, RecursionError, subprocess.SubprocessError):
        print("Bridge failed. Check the request file, trusted command and new output path.", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
