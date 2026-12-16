"""Test profile negotiation, then score a separate executable on all 104 calls."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

adapter = Path(__file__).resolve().parents[1] / "exchange" / "adapter.py"
command = sys.argv[1:] or ["node", "examples/post-capture.mjs"]
base = [sys.executable, "-I", "-B"]
def expect(code, *args):
    rc = subprocess.run([*base, adapter, *args], capture_output=True)
    if rc.returncode != code:
        raise AssertionError([args[0], rc.returncode, rc.stdout[:200], rc.stderr[:200]])
    return rc.stdout


with TemporaryDirectory() as tmp:
    folder = Path(tmp)
    profile = folder / "adapter.json"
    request = folder / "round"
    reply = folder / "reply.jsonl"
    dest = folder / "result"
    expect(0, "init", profile, "external-example", "1.2.3")
    expect(2, "init", profile, "other", "2.0.0")
    example = json.loads(profile.read_bytes())
    def put(data):
        profile.write_text(json.dumps(data), encoding="utf-8")
    contract = example["supports"][0]
    for delta in (dict(protocol="post-capture/v2"), dict(amount="float"),
                  dict(policies=["receipt-only"]),dict(state="global"),
                  dict(suiteSha256="a"*64),dict(transport="http")):
        put(dict(example, supports=[dict(contract, **delta)]))
        expect(2, "issue", profile, request)
        assert not request.exists()
    put(dict(example, command="unused"))
    expect(2, "check", profile)
    put(dict(example, supports=[contract,contract]))
    expect(2, "check", profile)
    profile.write_bytes(b'{"name":"duplicate",'+json.dumps(example).encode()[1:])
    expect(2, "check", profile)
    put(dict(example, supports=[dict(contract, protocol="post-capture/v2"),contract]))
    expect(0, "check", profile)
    put(example)
    expect(0, "issue", profile, request)
    subprocess.run([*base, adapter.with_name("bridge.py"), request/"send"/"requests.jsonl",
                    reply, "--", *command], check=True)
    put(dict(example, revision="1.2.4"))
    expect(2,"score",profile,request,reply,dest)
    assert not dest.exists()
    put(example)
    expect(0,"score",profile,request,reply,dest)
    record=json.loads((dest/"adapter.json").read_bytes())
    assert record["matched"] and not record["externalAdoption"] and record["exchange"]["count"]==104
    assert not record["canExecute"]
    def snapshot():
        return {f.name:f.read_bytes() for f in dest.iterdir()}
    saved=snapshot()
    expect(0,"audit",profile,request,reply,dest)
    assert saved == snapshot()
    for delta in [dict(matched=False), dict(canExecute=True), dict(externalAdoption=True),
                  dict(synthetic=False), dict(revision="1.2.4"),dict(suiteSha256="0"*64)]:
        forged=dict(record, **delta)
        (dest/"adapter.json").write_bytes(json.dumps(forged, sort_keys=True, separators=(",",":")).encode()+b"\n")
        expect(2,"audit",profile,request,reply,dest)
    for name, data in saved.items():
        (dest/name).write_bytes(b"{}")
        expect(2,"audit",profile,request,reply,dest)
        (dest/name).write_bytes(data)
    (dest/"adapter.json").unlink()
    expect(2,"audit",profile,request,reply,dest)
    (dest/"adapter.json").write_bytes(saved["adapter.json"])
    put(dict(example, revision="1.2.4"))
    expect(2,"audit",profile,request,reply,dest)
    put(example)
    assert saved==snapshot()
    # Byte-for-byte cross-language reference, without any adapter identity or input.
    match_file = folder / "same.json"
    expect(0, "matrix", profile, request, reply, dest, match_file)
    expect(2, "matrix", profile, request, reply, dest, match_file)
    node_file = folder / "node.json"
    subprocess.run(["node", adapter.parents[1]/"scripts"/"railway-proof.mjs", "matrix", node_file],
                   check=True)
    assert match_file.read_bytes() == node_file.read_bytes()
    assert b"external-example" not in match_file.read_bytes()
    assert len(json.loads(match_file.read_bytes())["data"]["rows"]) == 52
    rows=reply.read_text().splitlines()
    first=json.loads(rows[0])
    decision=first["decision"]
    if "attempts" in decision:
        decision=decision["attempts"][0]
    decision["mayContinue"]=not decision["mayContinue"]
    rows[0]=json.dumps(first)
    reply.write_text("\n".join(rows)+"\n")
    expect(2,"audit",profile,request,reply,dest)
    invalid = folder / "invalid.json"
    expect(2, "matrix", profile, request, reply, dest, invalid)
    assert not invalid.exists()
    expect(1,"score",profile,request,reply,folder/"mismatch")
    expect(1,"audit",profile,request,reply,folder/"mismatch")
    assert saved==snapshot()
    assert not json.loads((folder/"mismatch"/"adapter.json").read_bytes())["matched"]

    mismatch = folder / "different.json"
    expect(1, "matrix", profile, request, reply, folder/"mismatch", mismatch)
    assert mismatch.read_bytes() != match_file.read_bytes()
    changed = json.loads(rows[0])
    other = changed["decision"]
    other.get("attempts", [other])[0]["failedChecks"] = ["tool-private-message"]
    redacted = folder / "redacted.jsonl"
    redacted.write_bytes(("\n".join([json.dumps(changed), *rows[1:]])+"\n").encode())
    masked = folder / "masked.json"
    expect(1, "score", profile, request, redacted, folder/"custom")
    expect(1, "matrix", profile, request, redacted, folder/"custom", masked)
    assert b"tool-private-message" not in masked.read_bytes() and b'"other"' in masked.read_bytes()
    print("MATRIX_ADAPTER_PASS 104 decisions, mismatch, altered bytes, private labels")
    newer = folder / "profile-2.json"
    request2, reply2, dest2 = folder / "independent", folder / "answer2", folder / "verified"
    expect(0, "init", newer, example["name"], "1.2.4")
    expect(0, "issue", newer, request2)
    subprocess.run([*base, adapter.with_name("bridge.py"), request2/"send"/"requests.jsonl",
                    reply2, "--", *command], check=True)
    expect(0, "score", newer, request2, reply2, dest2)
    old = [profile, request, reply, folder/"mismatch"]
    new = [newer, request2, reply2, dest2]
    fixed = json.loads(expect(0, "compare", *old, *new))
    assert len(fixed["fixed"]) == 1 and not fixed["regressions"] and not fixed["remaining"]
    assert not fixed["externalAdoption"] and not fixed["canExecute"] and fixed["synthetic"]
    assert sum(p["passed"] for p in fixed["baseline"]["policies"]) == 103
    assert sum(p["passed"] for p in fixed["candidate"]["policies"]) == 104
    worse = json.loads(expect(1, "compare", *new, *old))
    assert worse["regressions"] == fixed["fixed"] and not worse["fixed"]
    assert not expect(2, "compare", *new, *new)
    assert not expect(2, "compare", *old, profile, request, reply, dest)
    stamp = (dest2/"adapter.json").read_bytes()
    (dest2/"adapter.json").write_bytes(b"{}")
    assert not expect(2, "compare", *old, *new)
    (dest2/"adapter.json").write_bytes(stamp)
    bad = [newer, request2, reply2, folder/"repeat-mismatch"]
    lines = reply2.read_text().splitlines()
    # A fresh nonce randomizes row order. Find the same policy and input.
    def inputs(round_path):
        return [json.loads(line) for line in (round_path/"send"/"requests.jsonl").read_bytes().splitlines()]
    target = next(row for row in inputs(request) if row["id"] == first["id"])
    token = next(row["id"] for row in inputs(request2)
                 if (row["policy"], row["input"]) == (target["policy"], target["input"]))
    index = next(i for i, line in enumerate(lines) if json.loads(line)["id"] == token)
    item = json.loads(lines[index])
    outcome = item["decision"]
    if "attempts" in outcome:
        outcome = outcome["attempts"][0]
    outcome["mayContinue"] = not outcome["mayContinue"]
    lines[index] = json.dumps(item)
    reply2.write_text("\n".join(lines)+"\n")
    expect(1, "score", *bad)
    repeated = json.loads(expect(1, "compare", *old, *bad))
    assert repeated["remaining"] == fixed["fixed"] and not repeated["regressions"]
    assert not expect(2, "compare", *old, *new)
    assert saved == snapshot()
    print("ADAPTER_COMPARE_PASS 2 independent rounds, fixed, regression, remaining, invalid evidence")
    print("ADAPTER_V1_PASS 104 calls, revision binding, incompatible profiles, mismatch control")
