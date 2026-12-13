"""Exercise the Go subprocess, force a policy mismatch, then replay its first failure."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

root = Path(__file__).resolve().parents[1]
kit = root / "conformance" / "post-capture-v1"
go = str(Path(sys.argv[1]).resolve(strict=True))
python = [sys.executable, "-I", "-B"]


def invoke(args, expected):
    proc = subprocess.run(python + list(map(str, args)), capture_output=True)
    if proc.returncode != expected:
        raise AssertionError("unexpected process exit " + str(proc.returncode))
    return proc.stdout


with TemporaryDirectory() as tmp:
    out = Path(tmp) / "results with spaces"
    cli = [root / "examples" / "check_adapter.py", "--output", out, "--"]
    # Simulate a broken tool integration. The Go executable receives only the
    # input on stdin and the wrong policy, never a fixture ID or expected result.
    broken = python + ["-c", "import os,sys; os.environ['VERIFICATION_CORE_CAPTURE_POLICY']='receipt-or-payment'; "
                       "os.execv(sys.argv[1],[sys.argv[1]])", go]
    invoke(cli + broken, 1)
    data = (out / "pair.json").read_bytes()
    pair = json.loads(data)
    strict, supplemental = pair["reports"]
    failures = [f["id"] for f in strict["failures"]]
    assert strict["passed"] == 45 and supplemental["passed"] == 52 and not pair["passed"]
    assert set(failures) == {"payment-alone", "payment-fallback", "bound-fallback",
                             "fallback-wrong-transaction", "fallback-wrong-currency",
                             "fallback-retry-and-reuse", "stale-fallback"}
    assert all(f["status"] == "mismatch" for f in strict["failures"])
    assert all(go.encode() not in f.read_bytes() for f in out.glob("*.json"))
    invoke(cli + [go], 2)
    assert (out / "pair.json").read_bytes() == data
    replay = [kit / "replay_case.py", "--policy", "receipt-only", "--from-report", out / "receipt-only.json", "--"]
    assert failures[0].encode() in invoke(replay + broken, 1)
    assert b"1/1 passed" in invoke(replay + [go], 0)
    explicit = [kit / "replay_case.py", "--policy", "receipt-only", "--case", "payment-fallback", "--"]
    assert b"0/1 passed" in invoke(explicit + broken, 1)
    assert b"1/1 passed" in invoke(explicit + [go], 0)
    print("GO REGRESSION PASS forced fallback 45/52 strict, 52/52 supplemental, seven mismatches, first failure and payment-fallback corrected")
