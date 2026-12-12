"""Black-box checks. No provider or actual credentials are used."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

RUNNER = Path(__file__).resolve().parents[1] / "conformance/post-capture-v1/check.py"


class Reports(unittest.TestCase):
    def test_failures_are_shareable(self):
        for adapter, code in [
            ('print("PRIVATE_MARKER")', "invalid_response"),
            ('print(\'{"mayContinue":false,"failedChecks":["PRIVATE_MARKER"]}\')', "mismatch"),
            ('import sys;sys.exit("PRIVATE_MARKER")', "adapter_error"),
        ]:
            with self.subTest(code=code), tempfile.TemporaryDirectory() as directory:
                target = Path(directory) / "result.json"
                args = [sys.executable, str(RUNNER), "--report", str(target), "--",
                        sys.executable, "-c", adapter]
                proc = subprocess.run(args, capture_output=True, text=True)
                self.assertEqual(proc.returncode, 1)
                raw = target.read_text(encoding="utf-8")
                self.assertNotIn("PRIVATE_MARKER", raw + proc.stdout + proc.stderr)
                report = json.loads(raw)
                self.assertEqual((report["total"], report["failed"]), (16, 16))
                self.assertEqual({c["status"] for c in report["suites"][0]["cases"]}, {code})
                self.assertEqual(subprocess.run(args, capture_output=True).returncode, 2)
                self.assertEqual(target.read_text(encoding="utf-8"), raw)


if __name__ == "__main__":
    unittest.main()
