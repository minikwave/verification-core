"""Exercise the file-only interface without importing a policy implementation."""
from collections import Counter
import json
from pathlib import Path
import subprocess
import sys
import tempfile

TOOL = Path(__file__).resolve().parents[1] / "exchange/exchange.py"
folder, answers = (Path(p).resolve() for p in sys.argv[1:])


def run(code, *args):
    p = subprocess.run([sys.executable, "-I", "-B", str(TOOL), *args], capture_output=True, cwd=work)
    assert b"PRIVATE_MARKER" not in p.stdout + p.stderr
    if p.returncode != code:
        print(p.stdout.decode()[:1100])
        raise AssertionError((p.returncode, code))
    return p.stdout


def read_rows(path):
    return [json.loads(s) for s in path.read_bytes().splitlines()]


def write(rows):
    candidate.write_bytes(b"".join(json.dumps(r).encode() + b"\n" for r in rows))


def invalid():
    run(2, "score", folder, candidate, work / "invalid")
    assert not (work / "invalid").exists()


with tempfile.TemporaryDirectory() as t:
    work = Path(t)
    sent = folder / "send"
    assert sorted(x.name for x in sent.iterdir()) == ["CONTRACT.md", "LICENSE", "requests.jsonl"]
    requests = read_rows(sent / "requests.jsonl")
    assert Counter(r["policy"] for r in requests) == {"receipt-only": 52, "receipt-or-payment": 52}
    assert len({r["id"] for r in requests}) == 104
    for r in requests:
        assert set(r) == {"id", "policy", "input"} and len(r["id"]) == 64
        assert not any('"' + k + '"' in json.dumps(r) for k in
                       ["expected", "failedChecks", "mayContinue", "profile", "use"])
    print("INPUT_ONLY PASS 104 requests, no labels or expected decisions")
    candidate = work / "answers.jsonl"
    original = read_rows(answers)
    write(reversed(original))
    good = work / "good"
    run(0, "score", folder, candidate, good)
    pair = json.loads((good / "pair.json").read_bytes())
    assert pair["passed"] and [r["passed"] for r in pair["reports"]] == [52, 52]
    for f in good.iterdir():
        assert not any(k in f.read_bytes() for k in (b"mayContinue", b"expectedAmountMinor", b"evidenceId"))
    run(2, "score", folder, candidate, good)
    print("EXCHANGE PASS receipt-only 52/52 receipt-or-payment 52/52 reordered, overwrite blocked")

    by_token = {r["id"]: r["decision"] for r in original}
    supplemental = {json.dumps(r["input"], sort_keys=True): by_token[r["id"]] for r in requests
                    if r["policy"] == "receipt-or-payment"}
    wrong = [dict(id=r["id"], policy=r["policy"], decision=supplemental[json.dumps(r["input"], sort_keys=True)])
             for r in requests]
    write(wrong)
    run(1, "score", folder, candidate, work / "wrong")
    pair = json.loads((work / "wrong/pair.json").read_bytes())
    assert [r["passed"] for r in pair["reports"]] == [45, 52]
    assert pair["reports"][0]["failures"][0]["id"] == "payment-alone"
    print("EXCHANGE WRONG POLICY PASS receipt-only 45/52 receipt-or-payment 52/52 first payment-alone")

    write(original[:-1])
    invalid()
    write(original[:-1] + [original[0]])
    invalid()
    write([dict(original[0], policy="invalid")] + original[1:])
    invalid()
    write([dict(original[0], id="0" * 64)] + original[1:])
    invalid()
    write([dict(original[0], debug="PRIVATE_MARKER")] + original[1:])
    invalid()
    bad = read_rows(answers)
    next(r for r in bad if "attempts" in r["decision"])["decision"]["attempts"].pop()
    write(bad)
    invalid()
    bad = read_rows(answers)
    next(r for r in bad if "attempts" not in r["decision"])["decision"]["mayContinue"] = 1
    write(bad)
    invalid()
    candidate.write_bytes(answers.read_bytes().replace(b'{"', b'{"id":"PRIVATE_MARKER","', 1))
    invalid()
    candidate.write_bytes(b"x" * (512 * 1024 + 1))
    invalid()
    new = work / "second"
    run(0, "issue", new)
    run(2, "issue", new)
    run(2, "score", new, answers, work / "stale")
    assert not (work / "stale").exists()
    print("EXCHANGE INPUT PASS missing, duplicate, wrong policy, unknown ID, extra field, sequence, boolean, duplicate key, oversize and stale round blocked")
