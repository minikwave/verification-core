"""Input-only client. Each worker owns one SQLite connection per transaction."""
import concurrent.futures
from contextlib import contextmanager
import json
import hashlib
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
STRICT = "receipt-only"
SUPPLEMENT = "receipt-or-payment"


def encode(x):
    return json.dumps(x, separators=(",", ":"), sort_keys=True, allow_nan=False)


def valid_id(x):
    return isinstance(x, str) and bool(x.strip())


def whole(x):
    return isinstance(x, str) and re.fullmatch(r"0|[1-9][0-9]*", x) is not None


def dollars(cents):
    s = str(cents).zfill(3)
    return s[:-2] + "." + s[-2:]


def woo(action, remaining, amount, status, **extra):
    payload = dict(action=action, remaining=dollars(remaining), amount=dollars(amount),
                   status=status, **extra)
    p = subprocess.run(["php", "-n", "-d", "allow_url_fopen=0", str(HERE / "gateway.php")],
                       input=encode(payload), capture_output=True, text=True, timeout=12)
    if p.returncode or p.stderr:
        raise RuntimeError("PHP did not complete cleanly: " + (p.stderr or p.stdout)[:300])
    return json.loads(p.stdout)


def open_case(path, order, policy):
    if policy not in (STRICT, SUPPLEMENT) or order["orderId"] != "31" or order["currency"] != "USD":
        raise ValueError("Only the synthetic USD order is supported")
    if not whole(order["paidMinor"]) or len(order["paidMinor"]) > 10:
        raise ValueError("Order total outside the harness range")
    total = int(order["paidMinor"])
    if not (valid_id(order["transactionId"]) if total else order["transactionId"] is None):
        raise ValueError("Invalid initial order")
    db = sqlite3.connect(path)
    try:
        state = dict(order=order, policy=policy, remaining=total, status="paid" if total else "pending",
                     pending=None, done={}, ids=[], adjustments=[])
        db.execute("CREATE TABLE ledger (id INTEGER PRIMARY KEY, data TEXT NOT NULL)")
        db.execute("INSERT INTO ledger VALUES (1,?)", (encode(state),))
        db.commit()
    finally:
        db.close()


@contextmanager
def change(path):
    db = sqlite3.connect(path, isolation_level=None, timeout=15)
    try:
        db.execute("BEGIN IMMEDIATE")
        state = json.loads(db.execute("SELECT data FROM ledger WHERE id=1").fetchone()[0])
        yield state
        db.execute("UPDATE ledger SET data=? WHERE id=1", (encode(state),))
        db.commit()
    finally:
        db.close()


def decision(s, code, called=False):
    return dict(code=code, invoked=called, status=s["status"], remainingMinor=str(s["remaining"]))


def check(s, x):
    order = s["order"]
    op, adjustment = x.get("operationId"), x.get("adjustmentId")
    if not valid_id(op) or not valid_id(adjustment) or x.get("action") not in ("refund", "cancel"):
        return "identity"
    receipt, payment = x.get("receipt"), x.get("payment")
    if not isinstance(receipt, dict):
        return "receipt"
    docs = [receipt] if payment is None else [receipt, payment]
    for record in docs:
        if (not isinstance(record, dict) or
                any(k not in record or record[k] != order[k] for k in ("currency", "orderId", "transactionId")) or
                record.get("action") != x["action"] or record.get("adjustmentId") != adjustment):
            return "binding"
    ids = [r.get("evidenceId") for r in docs]
    if not all(map(valid_id, ids)) or len(set(ids)) < len(ids):
        return "evidenceId"
    amount = x.get("amountMinor")
    selected = receipt.get("amountMinor")
    if selected is None and s["policy"] == SUPPLEMENT:
        selected = (payment or {}).get("amountMinor")
    if (not whole(amount) or selected != amount or
            (amount == "0") != (x["action"] == "cancel") or
            any(r.get("amountMinor") not in (None, amount) for r in docs)):
        return "amount"
    previous = s["done"].get(op)
    if previous is not None:
        return "retry" if previous == x else "retryConflict"
    if s["pending"] is not None:
        return "pending"
    if adjustment in s["adjustments"]:
        return "duplicateAdjustment"
    if set(ids).intersection(s["ids"]):
        return "duplicateEvidence"
    if s["status"] in ("cancelled", "refunded"):
        return "closed"
    if x["action"] == "cancel":
        if s["status"] != "pending":
            return "useRefund"
    elif s["status"] == "pending":
        return "unpaid"
    elif len(amount) > 10 or int(amount) > s["remaining"]:
        return "overBalance"
    return None


def observation_key(s, x):
    payload = [s["order"], s["policy"], s["remaining"], x]
    return hashlib.sha256(encode(payload).encode()).hexdigest()


def confirm(path, x, observed):
    # Only the local harness supplies observations. No evidence is taken from an HTTP caller.
    with change(path) as s:
        if s["pending"] != x:
            raise ValueError("No matching reservation")
        left = s["remaining"] - int(x["amountMinor"])
        if x["action"] == "cancel":
            code, event, gateway, status = "cancelled", "woocommerce_cancelled_order", [], "cancelled"
        else:
            code = "partial" if left else "refunded"
            status = "processing" if left else "refunded"
            event = "woocommerce_order_partially_refunded" if left else "woocommerce_order_fully_refunded"
            gateway = [[31, dollars(x["amountMinor"])]]
        if observed != dict(key=observation_key(s, x), status=status, events=[event], gateway=gateway):
            raise RuntimeError("WooCommerce outcome unconfirmed, reservation retained")
        s.update(remaining=left, status=code, pending=None)
        s["done"][x["operationId"]] = x
        s["adjustments"].append(x["adjustmentId"])
        for key in ("receipt", "payment"):
            if x.get(key) is not None:
                s["ids"].append(x[key]["evidenceId"])
        return decision(s, code, True)


def run(path, x, lost=False):
    with change(path) as s:
        rejected = check(s, x)
        if rejected:
            return decision(s, rejected)
        s["pending"] = x
        before = s["remaining"]
        state = "pending" if s["status"] == "pending" else "processing"
    # Reservation is committed before any native call. Unknown outcomes stay pending.
    observed = woo(x["action"], before, x["amountMinor"], state)
    observed["key"] = observation_key(s, x)
    with path.with_suffix(".events").open("a", encoding="utf8") as f:
        print(encode(observed), file=f, flush=True)
    if lost:
        sys.exit(79)
    return confirm(path, x, observed)


def worker(path, req, lost=False):
    p = subprocess.run([sys.executable, "-I", "-B", __file__, "lost" if lost else "step", str(path)],
                       input=encode(req), text=True, capture_output=True, timeout=30)
    if p.returncode != (79 if lost else 0):
        raise RuntimeError("Worker failed: " + p.stderr[-370:])
    return None if lost else json.loads(p.stdout)


def controls(root):
    # Controls are outside the scored batch. Native calls use a fresh PHP process.
    for left in (1000, 700):
        r = woo("refund", left, 300, "processing")
        assert r["events"] == ["woocommerce_order_partially_refunded"] and r["gateway"] == [[31, "3.00"]]
    assert woo("refund", 700, 701, "processing")["gateway"] == []
    assert woo("refund", 700, 300, "processing", accept=False)["events"] == []
    assert woo("cancel", 1000, 0, "processing")["events"] == []
    assert woo("cancel", 0, 0, "pending", permission=False)["events"] == []
    print("ADJUST NATIVE two valid 300 partial callbacks, over-balance denied, gateway decline, paid and unauthorized cancel blocked")
    order = dict(orderId="31", transactionId="t", currency="USD", paidMinor="1000")
    x = dict(operationId="op", adjustmentId="a", action="refund", amountMinor="300")
    x["receipt"] = dict(orderId="31", transactionId="t", currency="USD", amountMinor="300",
                        adjustmentId="a", action="refund", evidenceId="e")
    path = root / "race.db"
    open_case(path, order, STRICT)
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        answers = list(pool.map(lambda _: worker(path, x), range(8)))
    assert sum(a["invoked"] for a in answers) == 1
    assert all(a["code"] in ("partial", "pending", "retry") for a in answers)
    assert worker(path, dict(x, operationId="different"))["code"] == "duplicateAdjustment"
    assert worker(path, x)["code"] == "retry"
    assert len(path.with_suffix(".events").read_text().splitlines()) == 1
    print("ADJUST RACE PASS eight processes, one native call, retry and duplicate distinguished")
    path = root / "lost.db"
    open_case(path, order, SUPPLEMENT)
    worker(path, x, lost=True)
    assert worker(path, x)["code"] == "pending"
    assert worker(path, dict(x, operationId="other"))["code"] == "pending"
    try:
        confirm(path, x, {})
    except RuntimeError:
        pass
    else:
        raise AssertionError("Empty observation accepted")
    assert worker(path, x)["code"] == "pending"
    observation = json.loads(path.with_suffix(".events").read_bytes())
    try:
        confirm(path, x, dict(observation, key="another-request"))
    except RuntimeError:
        pass
    else:
        raise AssertionError("Unbound observation accepted")
    assert confirm(path, x, observation)["remainingMinor"] == "700"
    assert worker(path, x)["code"] == "retry"
    assert len(path.with_suffix(".events").read_text().splitlines()) == 1
    print("ADJUST RECOVERY PASS exit after callback, pending held, empty and unrelated proof blocked, reconciled, one callback")


if __name__ == "__main__":
    if sys.argv[1] in ("step", "lost"):
        print(encode(run(Path(sys.argv[2]), json.load(sys.stdin), sys.argv[1] == "lost")))
    else:
        with tempfile.TemporaryDirectory() as tmp, Path(sys.argv[1]).open("x") as out:
            root = Path(tmp)
            controls(root)
            for idx, line in enumerate(sys.stdin):
                row = json.loads(line)
                db = root / f"{idx}.db"
                open_case(db, row["order"], row["policy"])
                results = [worker(db, x) for x in row["requests"]]
                log = db.with_suffix(".events")
                recorded = log.read_text().splitlines() if log.is_file() else []
                assert len(recorded) == sum(r["invoked"] for r in results)
                print(encode(dict(id=row["id"], steps=results)), file=out)
