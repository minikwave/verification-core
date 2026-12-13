"""Exercise the packed pair checker with independent report files."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

kit, strict, supplemental = map(Path, sys.argv[1:])


def check(a, b, expected):
    args = ["-B", str(kit / "review_pair.py"), str(a), str(b)]
    p = subprocess.run([sys.executable, *args], capture_output=True)
    isolated = subprocess.run([sys.executable, "-I", *args], capture_output=True)
    assert (isolated.returncode, isolated.stdout, isolated.stderr) == (p.returncode, p.stdout, p.stderr), (
        "isolated pair check differs", isolated.returncode, p.returncode
    )
    assert p.returncode == expected, (p.returncode, expected)
    assert b"PRIVATE_INPUT" not in p.stdout + p.stderr
    if expected == 2:
        assert not p.stdout
        return
    result = json.loads(p.stdout)
    assert result["passed"] is (expected == 0)
    assert [r["policy"] for r in result["reports"]] == ["receipt-only", "receipt-or-payment"]
    assert [r["total"] for r in result["reports"]] == [52, 52]
    return result["reports"]


check(strict, supplemental, 0)
check(supplemental, strict, 2)
check(strict, strict, 2)
with TemporaryDirectory() as tmp:
    changed = Path(tmp) / "other.json"
    check(strict, changed, 2)
    for i, path in enumerate([strict, supplemental]):
        pair = [strict, supplemental]
        pair[i] = changed
        doc = json.loads(path.read_bytes())
        suite = doc["suites"][-1]
        case = suite["cases"][-1]
        case["status"] = "mismatch"
        suite["passed"] -= 1
        doc["passed"] -= 1
        doc["failed"] += 1
        changed.write_text(json.dumps(doc), encoding="utf8")
        reports = check(*pair, 1)
        assert reports[i]["failures"] == [{"profile":suite["profile"], **case}]
        assert reports[1-i]["failures"] == []
        case["output"] = "PRIVATE_INPUT"
        changed.write_text(json.dumps(doc), encoding="utf8")
        check(*pair, 2)
print("ISOLATED_PAIR_PASS identical exit codes, summaries and errors in both Python modes")
print("PAIR_PASS 104 outcomes, swapped, duplicated, missing, both mismatch paths, extra fields held")
