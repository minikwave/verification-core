import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "conformance/post-capture-v1"))
from adapter import run


def attempt(op, second):
    def record(key, issued):
        return dict(transactionId="t", amountMinor="5", currency="USD", evidenceId=key, issuedAtMs=issued)
    return dict(operationId=op, nowMs=12, maxAgeMs=2, capture=dict(
        expectedTransactionId="t", expectedAmountMinor="5",
        receipt=record("r", 11), payment=record("p", second)))


for policy in ("receipt-only", "receipt-or-payment"):
    rows = run(dict(attempts=[attempt("a", 9), attempt("b", 10), attempt("b", 10),
                              attempt("a", 10), attempt("b", True)]), policy)["attempts"]
    assert [r["use"] for r in rows] == ["rejected", "first-use", "retry", "rejected", "rejected"]
    assert [r["failedChecks"] for r in rows] == [["staleEvidence"], [], [], ["duplicateEvidence"], ["issuedAtMs"]]
print("PYTHON PASS no partial claim")
