#!/usr/bin/env python3
"""Non-executable adapter profiles for the existing post-capture exchange."""
import argparse
import re
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import exchange as x
from audit import audit

# Digest of the canonical reviewer's 104 request bytes using a fixed probe nonce.
# Production issues always use random nonces. A checker change needs a profile review.
SUITE = "76d830f353ef4f286996175a0858e84fd11d00272b53aacb9658a4759934a1e9"
VERSION = "verification-core/adapter-v1"
CONTRACT = {"protocol": "post-capture/v1", "transport": "jsonl",
            "policies": list(x.POLICIES), "state": "per-request",
            "amount": "minor-unit-string", "suiteSha256": SUITE}


def validate(profile):
    x.exact(profile, ("schema", "name", "revision", "supports"))
    x.require(profile["schema"] == VERSION)
    for key in ("name", "revision"):
        x.require(isinstance(profile[key], str) and
                  re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._+-]{0,79}", profile[key]))
    supported = profile["supports"]
    x.require(isinstance(supported, list) and 0 < len(supported) <= 8)
    seen = set()
    for item in supported:
        x.exact(item, CONTRACT)
        protocol = item["protocol"]
        x.require(isinstance(protocol, str) and re.fullmatch(r"post-capture/v[1-9][0-9]*", protocol))
        x.require(protocol not in seen)
        seen.add(protocol)
        if protocol == CONTRACT["protocol"]:
            x.require(item == CONTRACT)
    x.require(CONTRACT in supported)
    return x.sha(x.encoded(profile))


def matrix(observed):
    """Only public IDs, boolean gates, closed check names and use outcomes leave the audit."""
    codes = {"amount", "currency", "duplicateEvidence", "evidenceId", "futureEvidence",
             "issuedAtMs", "receipt", "retryConflict", "staleEvidence", "transactionId", "useContext"}

    def steps(value):
        return [[s["mayContinue"], sorted(c if c in codes else "other" for c in s["failedChecks"]),
                 s.get("use")] for s in value.get("attempts", [value])]

    indexed = {(case, policy): steps(value)
               for (policy, _, case), value in observed.items()}
    ids = sorted({case for case, _ in indexed})
    x.require(len(ids) == 52 and len(indexed) == len(observed) == 104)
    data = dict(schema="verification-core/decision-matrix-v1", suiteSha256=SUITE,
                policies=list(x.POLICIES), synthetic=True, canExecute=False, externalAdoption=False,
                rows=[[case, *(indexed[case, p] for p in x.POLICIES)] for case in ids])
    return x.encoded(dict(data=data, sha256=x.sha(x.encoded(data)))) + b"\n"


def compare(args):
    # Each side has an independent nonce and is audited before producing output.
    def side(prefix):
        values = {name: getattr(args, prefix + "_" + name)
                  for name in ("profile", "round", "responses", "results")}
        return run(argparse.Namespace(action="audit", **values), silent=True)

    before, past = side("before")
    after, current = side("after")
    x.require(before["name"] == after["name"] and before["revision"] != after["revision"])
    x.require(past["requests_sha256"] != current["requests_sha256"])

    def failed(audited):
        return {(row["policy"], item["profile"], item["id"])
                for row in audited["scores"] for item in row["mismatches"]}

    def describe(record, audited):
        return dict(revision=record["revision"], adapterSha256=record["adapterSha256"],
                    requestsSha256=audited["requests_sha256"], responsesSha256=audited["responses_sha256"],
                    policies=[dict(policy=r["policy"], passed=r["passed"], total=r["total"])
                              for r in audited["scores"]])

    def cases(keys):
        return [dict(policy=p, profile=f, id=i) for p, f, i in sorted(keys)]

    old, new = failed(past), failed(current)
    delta = dict(schema="verification-core/adapter-comparison-v1", name=before["name"],
                 protocol=CONTRACT["protocol"], suiteSha256=SUITE,
                 baseline=describe(before, past), candidate=describe(after, current),
                 regressions=cases(new - old), fixed=cases(old - new), remaining=cases(old & new),
                 synthetic=True, canExecute=False, externalAdoption=False)
    print(x.encoded(delta).decode("utf-8"))
    return int(bool(new))


def run(args, silent=False):
    if args.action == "compare":
        return compare(args)
    full, _ = x.rows("0"*64)
    x.require(x.sha(full) == SUITE)
    if args.action == "init":
        profile = dict(schema=VERSION, name=args.name, revision=args.revision, supports=[CONTRACT])
        validate(profile)
        with args.profile.open("xb") as stream:
            stream.write(x.encoded(profile)+b"\n")
        return 0
    profile = x.parse(x.read(args.profile))
    identity = validate(profile)
    if args.action == "check":
        print("ADAPTER_READY post-capture/v1", identity)
        return 0
    if args.action == "issue":
        x.issue(args.round)
        (args.round / "adapter.sha256").write_text(identity, encoding="ascii")
        return 0
    x.require(x.read(args.round / "adapter.sha256") == identity.encode("ascii"))
    if args.action in ("audit", "matrix"):
        # Derive the verdict from the raw exchange and policy fixtures. Never
        # trust the claimed match flag or run the participant's command.
        recomputed, observed = audit(args.round, args.responses, args.results)
        status = 0 if recomputed["passed"] else 1
    else:
        status = x.score(args.round, args.responses, args.results)
    score = x.parse(x.read(args.results / "exchange.json"))
    record = dict(schema="verification-core/adapter-result-v1", adapterSha256=identity,
                  name=profile["name"], revision=profile["revision"], protocol=CONTRACT["protocol"],
                  suiteSha256=SUITE, matched=status == 0, synthetic=True,
                  canExecute=False, externalAdoption=False, exchange=score)
    evidence = x.encoded(record)+b"\n"
    if args.action in ("audit", "matrix"):
        x.require(score["requests_sha256"] == recomputed["requests_sha256"] and
                  score["responses_sha256"] == recomputed["responses_sha256"])
        x.require(x.read(args.results / "adapter.json") == evidence)
        if args.action == "matrix":
            output = matrix(observed)
            with args.output.open("xb") as f:
                f.write(output)
            print("MATRIX_SHA256", x.parse(output)["sha256"])
            return status
        if silent:
            return record, recomputed
        print("ADAPTER_MATCH" if not status else "ADAPTER_MISMATCH", identity)
        for row in recomputed["scores"]:
            print(row["policy"], str(row["passed"]) + "/" + str(row["total"]))
        return status
    with (args.results / "adapter.json").open("xb") as out:
        out.write(evidence)
    return status


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(required=True, dest="action")
    for action in ("init", "check", "issue", "score", "audit", "matrix"):
        cmd = commands.add_parser(action)
        cmd.add_argument("profile", type=Path)
        if action == "init":
            cmd.add_argument("name")
            cmd.add_argument("revision")
        if action in ("issue", "score", "audit", "matrix"):
            cmd.add_argument("round", type=Path)
        if action in ("score", "audit", "matrix"):
            cmd.add_argument("responses", type=Path)
            cmd.add_argument("results", type=Path)
        if action == "matrix":
            cmd.add_argument("output", type=Path)
    diff = commands.add_parser("compare", help="re-audit two independent revisions and list changed cases")
    for prefix in ("before", "after"):
        for name in ("profile", "round", "responses", "results"):
            diff.add_argument(prefix + "_" + name, type=Path)
    args = parser.parse_args()
    try:
        return run(args)
    except (OSError, TypeError, ValueError, KeyError, RecursionError, x.subprocess.SubprocessError):
        print("INCOMPATIBLE_OR_INVALID Check the v1 profile, revision, round and response file.",
              file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
