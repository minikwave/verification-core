"""Look up a previously returned decision using the checker's exact input."""
import hashlib
import json
import os
from pathlib import Path
import sys

data = [os.environ["VERIFICATION_CORE_CAPTURE_POLICY"], json.load(sys.stdin)]
key = json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")
answers = json.loads(Path(sys.argv[1]).read_bytes())
print(json.dumps(answers[hashlib.sha256(key).hexdigest()], allow_nan=False))
