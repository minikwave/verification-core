"""Adversarial report edits are synthetic. Never echo untrusted fields."""
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

kit, original, policy = sys.argv[1:]
source = json.loads(Path(original).read_bytes())
with TemporaryDirectory() as tmp:
    path = Path(tmp) / "input.json"

    def check(value, status):
        path.write_text(value if isinstance(value, str) else json.dumps(value), encoding="utf-8")
        result = subprocess.run([sys.executable, str(Path(kit) / "compare_reports.py"),
                                 "--policy", policy, original, str(path)], capture_output=True)
        assert result.returncode == status, result.returncode
        assert b"PRIVATE_FIXTURE" not in result.stdout + result.stderr
        return result.stdout

    def edited(edit):
        doc = deepcopy(source)
        edit(doc, doc["suites"][0], doc["suites"][0]["cases"])
        check(doc, 2)

    check(source, 0)
    for change in (
        lambda d, s, rows: d.update(policy="other"),
        lambda d, s, rows: d.update(runner_sha256="0"*64),
        lambda d, s, rows: s.update(fixture_sha256="0"*64),
        lambda d, s, rows: s.update(policy_sha256="0"*64),
        lambda d, s, rows: d.update(failed=False),
        lambda d, s, rows: rows.pop(),
        lambda d, s, rows: rows[0].update(id=rows[1]["id"]),
        lambda d, s, rows: rows[0].update(status="mismatch"),
        lambda d, s, rows: rows[0].update(output="PRIVATE_FIXTURE"),
        lambda d, s, rows: rows[0].update(status="PRIVATE_FIXTURE"),
    ):
        edited(change)
    check('{"failed":0,' + json.dumps(source)[1:], 2)
    check(" " * 131073, 2)
    mismatch = deepcopy(source)
    first = mismatch["suites"][0]["cases"][0]
    first["status"] = "mismatch"
    mismatch["suites"][0]["passed"] -= 1
    mismatch["passed"] -= 1
    mismatch["failed"] += 1
    assert first["id"].encode() in check(mismatch, 1)
    print("REPLAY_CHECK", policy, "12 invalid, one mismatch and one pass")
