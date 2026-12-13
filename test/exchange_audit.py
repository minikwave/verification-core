"""Regression checks for two file-only exchanges. No implementation is imported."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parents[1] / "exchange"
one, first, two, second = (Path(p).resolve() for p in sys.argv[1:])


def invoke(tool, code, *args):
    proc = subprocess.run([sys.executable, "-I", "-B", here / tool, *args],
                          capture_output=True, cwd=root)
    assert b"PRIVATE_MARKER" not in proc.stdout + proc.stderr
    assert proc.returncode == code, (tool, proc.returncode, code, proc.stderr[:150])
    if tool == "audit.py" and code == 2:
        assert not proc.stdout
    return proc.stdout


def verify(code, *args):
    return invoke("audit.py", code, *args)


def lines(path):
    return [json.loads(s) for s in path.read_bytes().splitlines()]


def change(round_dir, response, path, label):
    requests = lines(round_dir / "send/requests.jsonl")
    ids = {json.dumps(r["input"], sort_keys=True): r["id"] for r in requests
           if r["policy"] == "receipt-only" and len(r["input"].get("attempts", [])) >= 2}
    target = ids[sorted(ids)[0]]
    answers = lines(response)
    for row in answers:
        if row["id"] == target:
            row["decision"]["attempts"][1]["failedChecks"] = [label]
    path.write_text("".join(json.dumps(r) + "\n" for r in answers), encoding="utf-8")


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    left = (one, first, root / "a")
    right = (two, second, root / "b")
    for triple in [left, right]:
        invoke("exchange.py", 0, "score", *triple)
    result = json.loads(verify(0, *left, "--other", *right))
    assert result["all_passed"] and result["same_decisions"] and not result["changed"]
    assert len(result["runs"]) == 2 and not result["independent_operators_verified"]
    assert [[s["passed"] for s in run["scores"]] for run in result["runs"]] == [[52, 52], [52, 52]]
    print("AUDIT PASS two distinct rounds, 104/104 each, identical decisions")
    verify(2, *left, "--other", *left)
    verify(2, one, second, left[2])
    reformatted = root / "reordered"
    reformatted.write_bytes(b"\n".join(reversed(first.read_bytes().splitlines())) + b"\n")
    verify(2, one, reformatted, left[2])
    for filename, key, value in [("pair.json", "passed", 1), ("exchange.json", "count", 1),
                                 ("receipt-only.json", "total", 51), ("receipt-or-payment.json", "failed", 1)]:
        path = left[2] / filename
        original = path.read_bytes()
        body = json.loads(original)
        body[key] = value
        path.write_bytes(json.dumps(body).encode())
        verify(2, *left)
        path.write_bytes(original)
    print("AUDIT REJECT PASS reused round, mixed files, reordered replies and four altered records")
    l = (one, root / "response-1", root / "bad-a")
    r = (two, root / "response-2", root / "bad-b")
    change(one, first, l[1], "PRIVATE_MARKER_1")
    change(two, second, r[1], "PRIVATE_MARKER_2")
    for triple in [l, r]:
        invoke("exchange.py", 1, "score", *triple)
    # The same public summaries hide different private diagnostic strings.
    assert (l[2] / "pair.json").read_bytes() == (r[2] / "pair.json").read_bytes()
    out = root / "audit.json"
    verify(1, *l, "--other", *r, "--out", out)
    before = out.read_bytes()
    assert b"PRIVATE_MARKER" not in before and b"expectedAmountMinor" not in before
    result = json.loads(before)
    assert not result["same_decisions"] and not result["all_passed"]
    assert len(result["changed"]) == 1 and result["changed"][0]["policy"] == "receipt-only"
    assert result["changed"][0]["differences"] == [{"step": 2, "fields": ["checks"]}]
    assert [s["passed"] for s in result["runs"][0]["scores"]] == [51, 52]
    verify(2, *left, "--out", out)
    assert out.read_bytes() == before
    # A self-consistent, entirely successful report from a different response must fail.
    for name in ("pair.json", "receipt-only.json", "receipt-or-payment.json"):
        (l[2] / name).write_bytes((left[2] / name).read_bytes())
    meta = json.loads((l[2] / "exchange.json").read_bytes())
    meta["pair_sha256"] = json.loads((left[2] / "exchange.json").read_bytes())["pair_sha256"]
    (l[2] / "exchange.json").write_bytes(json.dumps(meta).encode())
    verify(2, *l)
    print("AUDIT DIFF PASS equal totals 51/52 and 52/52, step 2 differing checks, redacted, overwritten score blocked")
