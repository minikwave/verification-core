"""Black-box checks for a packed single-case replay."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory


kit, strict = map(Path, sys.argv[1:])
python = [sys.executable, "-I", "-B"]
adapter = python + [str(kit / "adapter.py")]


def run(policy, flags, expected, command=adapter):
    proc = subprocess.run(python + [str(kit / "replay_case.py"), "--policy", policy] +
                          list(map(str, flags)) + ["--"] + command, capture_output=True)
    if proc.returncode != expected or b"PRIVATE_VALUE" in proc.stderr + proc.stdout:
        raise AssertionError("unsafe or incorrect replay")
    return proc.stdout


for policy in ["receipt-only", "receipt-or-payment"]:
    for case in ["payment-fallback", "receipt-wrong-currency", "fresh-and-normal-retry"]:
        result = run(policy, ["--case", case], 0)
        assert case.encode() in result and b"1/1 passed" in result

with TemporaryDirectory() as tmp:
    marker = Path(tmp) / "invocations"
    # This deliberate regression runs a permissive adapter for a strict case.
    permissive = python + ["-c",
        "import os,runpy,sys;open(sys.argv[1],'a').write('x');"
        "os.environ['VERIFICATION_CORE_CAPTURE_POLICY']='receipt-or-payment';"
        "runpy.run_path(sys.argv[2],run_name='__main__')", str(marker), str(kit / "adapter.py")]
    doc = json.loads(strict.read_bytes())
    for suite in doc["suites"]:
        for case in suite["cases"]:
            if case["id"] in ("payment-fallback", "fresh-and-normal-retry"):
                case["status"] = "mismatch"
                suite["passed"] -= 1
                doc["failed"] += 1
                doc["passed"] -= 1
    report = Path(tmp) / "regression.json"
    report.write_text(json.dumps(doc), encoding="utf-8")
    flags = ["--from-report", report]
    assert b"payment-fallback" in run("receipt-only", flags, 1, permissive)
    assert marker.read_text() == "x"
    assert b"payment-fallback" in run("receipt-only", flags, 0)
    run("receipt-or-payment", flags, 2, permissive)
    run("receipt-only", ["--from-report", strict], 2, permissive)
    run("receipt-only", ["--case", "PRIVATE_VALUE"], 2, permissive)
    doc["command"] = "PRIVATE_VALUE"
    report.write_text(json.dumps(doc), encoding="utf-8")
    run("receipt-only", flags, 2, permissive)
    assert marker.read_text() == "x"
    run("receipt-only", ["--case", "matched"], 1,
        python + ["-c", "import sys;print('PRIVATE_VALUE');sys.exit('PRIVATE_VALUE')"])
print("SINGLE_PASS three suites, two policies, one failed case reproduced and fixed, four invalid selections blocked")
