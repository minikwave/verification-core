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


def run(args):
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
    if args.action == "audit":
        # Derive the verdict from the raw exchange and policy fixtures. Never
        # trust the claimed match flag or run the participant's command.
        recomputed, _ = audit(args.round, args.responses, args.results)
        status = 0 if recomputed["passed"] else 1
    else:
        status = x.score(args.round, args.responses, args.results)
    score = x.parse(x.read(args.results / "exchange.json"))
    record = dict(schema="verification-core/adapter-result-v1", adapterSha256=identity,
                  name=profile["name"], revision=profile["revision"], protocol=CONTRACT["protocol"],
                  suiteSha256=SUITE, matched=status == 0, synthetic=True,
                  canExecute=False, externalAdoption=False, exchange=score)
    evidence = x.encoded(record)+b"\n"
    if args.action == "audit":
        x.require(score["requests_sha256"] == recomputed["requests_sha256"] and
                  score["responses_sha256"] == recomputed["responses_sha256"])
        x.require(x.read(args.results / "adapter.json") == evidence)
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
    for action in ("init", "check", "issue", "score", "audit"):
        cmd = commands.add_parser(action)
        cmd.add_argument("profile", type=Path)
        if action == "init":
            cmd.add_argument("name")
            cmd.add_argument("revision")
        if action in ("issue", "score", "audit"):
            cmd.add_argument("round", type=Path)
        if action in ("score", "audit"):
            cmd.add_argument("responses", type=Path)
            cmd.add_argument("results", type=Path)
    args = parser.parse_args()
    try:
        return run(args)
    except (OSError, TypeError, ValueError, KeyError, RecursionError, x.subprocess.SubprocessError):
        print("INCOMPATIBLE_OR_INVALID Check the v1 profile, revision, round and response file.",
              file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
