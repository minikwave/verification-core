"""Exchange decisions, never commands, between a reviewer and a separate tool."""
import argparse
import hashlib
import json
import secrets
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
KIT = HERE.parent / "conformance" / "post-capture-v1"
sys.path.insert(0, str(KIT))
from compare_reports import FILES, digest, unique
from review_pair import POLICIES, review

LIMIT = 512 * 1024


def require(ok):
    if not ok:
        raise ValueError("invalid exchange")


def encoded(row):
    return json.dumps(row, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")


def read(path):
    with path.open("rb") as f:
        data = f.read(LIMIT + 1)
    require(0 < len(data) <= LIMIT)
    return data


def parse(data):
    return json.loads(data.decode("utf-8"), object_pairs_hook=unique)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def rows(nonce):
    require(isinstance(nonce, str) and len(nonce) == 64 and bytes.fromhex(nonce).hex() == nonce)
    version = [digest(f) for f in (*FILES, "policy-overrides.json", "check.py")]
    version.append(sha(read(HERE / "CONTRACT.md")))
    requests, lookup = [], {}
    for name in FILES:
        for case in parse(read(KIT / name))["cases"]:
            for policy in POLICIES:
                value = case["input"]
                token = sha(encoded([nonce, version, policy, value]))
                require(token not in lookup)
                lookup[token] = (policy, value, case["id"])
                requests.append({"id": token, "policy": policy, "input": value})
    require(len(requests) == 104)
    return b"".join(encoded(r) + b"\n" for r in sorted(requests, key=lambda r: r["id"])), lookup


def issue(folder):
    nonce = secrets.token_hex(32)
    data, _ = rows(nonce)
    folder.mkdir(mode=0o700)
    target = folder / "send"
    target.mkdir()
    (folder / "round.txt").write_bytes(nonce.encode("ascii"))
    for path in (HERE / "CONTRACT.md", HERE.parent / "LICENSE"):
        (target / path.name).write_bytes(read(path))
    (target / "requests.jsonl").write_bytes(data)
    print("ISSUED 104 inputs, two policies, send only the send/ folder")
    print("REQUESTS SHA256", sha(data))
    return 0


def exact(obj, keys):
    require(type(obj) is dict and set(obj) == set(keys))


def decision(obj, reuse=False):
    exact(obj, ["mayContinue", "failedChecks"] + (["use"] if reuse else []))
    require(type(obj["mayContinue"]) is bool)
    fail = obj["failedChecks"]
    require(isinstance(fail, list) and len(fail) <= 32)
    require(all(type(c) is str and 0 < len(c) <= 64 for c in fail))
    if reuse:
        require(obj["use"] in ("first-use", "retry", "rejected"))


def collect(answers, lookup):
    out = {}
    for line in answers.splitlines():
        reply = parse(line)
        exact(reply, ["id", "policy", "decision"])
        token = reply["id"]
        require(isinstance(token, str) and token in lookup)
        policy, value, _ = lookup[token]
        require(policy == reply["policy"])
        key = sha(encoded([policy, value]))
        require(key not in out)
        result = reply["decision"]
        if "attempts" in value:
            exact(result, ["attempts"])
            attempts = result["attempts"]
            require(type(attempts) is list and len(attempts) == len(value["attempts"]))
            for item in attempts:
                decision(item, True)
        else:
            decision(result)
        out[key] = result
    require(len(out) == len(lookup))
    return out


def score(folder, responses, dest):
    requests, lookup = rows(read(folder / "round.txt").decode("ascii"))
    require(read(folder / "send" / "requests.jsonl") == requests)
    require(read(folder / "send" / "CONTRACT.md") == read(HERE / "CONTRACT.md"))
    answers = read(responses)
    decisions = collect(answers, lookup)
    require(not dest.exists())
    # The existing checker runs a fixed local data reader, never a contributor command.
    with tempfile.TemporaryDirectory() as temp:
        tmp = Path(temp)
        cache = tmp / "decisions.json"
        cache.write_bytes(encoded(decisions))
        paths = []
        for policy in POLICIES:
            report = tmp / (policy + ".json")
            cmd = [sys.executable, "-I", "-B", str(KIT / "check.py"), "--policy", policy,
                   "--suite", "all", "--report", str(report), "--", sys.executable, "-I", "-B",
                   str(HERE / "answer.py"), str(cache)]
            rc = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode
            require(rc in (0, 1))
            paths.append(report)
        summary = review(*paths)
        by_id = {(p, name): key for key, (p, _, name) in lookup.items()}
        for row in summary["reports"]:
            require(all(f["status"] == "mismatch" for f in row["failures"]))
        dest.mkdir(mode=0o700)
        for path in paths:
            (dest / path.name).write_bytes(read(path))
        (dest / "pair.json").write_bytes(encoded(summary) + b"\n")
        meta = {"schema": "verification-core.exchange.v1", "requests_sha256": sha(requests),
                "responses_sha256": sha(answers), "contract_sha256": sha(read(HERE / "CONTRACT.md")),
                "pair_sha256": sha(read(dest / "pair.json")), "count": len(decisions)}
        (dest / "exchange.json").write_bytes(encoded(meta) + b"\n")
    for row in summary["reports"]:
        print(row["policy"], str(row["passed"]) + "/52")
        for failure in row["failures"]:
            print("MISMATCH", failure["id"], by_id[row["policy"], failure["id"]])
    return int(not summary["passed"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    sub.add_parser("issue").add_argument("round", type=Path)
    grade = sub.add_parser("score")
    grade.add_argument("round", type=Path)
    grade.add_argument("responses", type=Path)
    grade.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        if args.action == "issue":
            return issue(args.round)
        return score(args.round, args.responses, args.output)
    except (OSError, ValueError, KeyError, TypeError, RecursionError, subprocess.SubprocessError):
        print("Invalid or incomplete exchange. Check version, round, IDs, policy, shape and new output path.",
              file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
