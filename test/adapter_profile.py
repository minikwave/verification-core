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
    rows=reply.read_text().splitlines()
    first=json.loads(rows[0])
    decision=first["decision"]
    if "attempts" in decision:
        decision=decision["attempts"][0]
    decision["mayContinue"]=not decision["mayContinue"]
    rows[0]=json.dumps(first)
    reply.write_text("\n".join(rows)+"\n")
    expect(2,"audit",profile,request,reply,dest)
    expect(1,"score",profile,request,reply,folder/"mismatch")
    expect(1,"audit",profile,request,reply,folder/"mismatch")
    assert saved==snapshot()
    assert not json.loads((folder/"mismatch"/"adapter.json").read_bytes())["matched"]
    print("ADAPTER_V1_PASS 104 calls, revision binding, incompatible profiles, mismatch control")
