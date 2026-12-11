"""Run an external adapter on each post-capture-v1 fixture (Python 3.8+)."""
import json
from pathlib import Path
import subprocess
import sys


def main(command):
    if not command:
        print("Usage: python check.py -- COMMAND [ARG ...]", file=sys.stderr)
        return 2
    suite = json.loads(Path(__file__).with_name("cases.json").read_text(encoding="utf-8"))
    failures = 0
    for case in suite["cases"]:
        try:
            result = subprocess.run(
                command,
                input=json.dumps(case["input"]),
                capture_output=True,
                encoding="utf-8",
                timeout=15,
                check=True,
            )
            decision = json.loads(result.stdout)
            expected = case["expected"]
            # JSON numbers and booleans must stay distinct in every language.
            if (decision["mayContinue"] is not expected["mayContinue"]
                    or sorted(decision["failedChecks"]) != expected["failedChecks"]
                    or not isinstance(decision["failedChecks"], list)):
                raise ValueError(f"expected {expected!r}, got {decision!r}")
        except (OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError) as error:
            print(f"FAIL {case['id']}: {error}", file=sys.stderr)
            failures += 1
    total = len(suite["cases"])
    print(f"{suite['profile']}: {total - failures}/{total} passed")
    return int(failures > 0)


if __name__ == "__main__":
    args = sys.argv[1:]
    sys.exit(main(args[1:] if args[:1] == ["--"] else args))
