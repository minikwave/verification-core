# Check a delivered file

Use this example for a downloaded PDF, video or report kept in a trusted local directory. Supply the request ID from your original order, a separate acceptance record from a trusted reviewer, and the local artifact. The manifest cannot select the file path.

From the repository root on Node 22.14 or newer, try a fixture containing exactly the three ASCII characters `abc`.

```sh
node examples/delivered-file/check.mjs order-7 examples/delivered-file/accepted.json examples/delivered-file/report.txt
node --test test/file-delivery.test.js
```

Expected output is `{"status":"PASS","issues":[],"canCharge":false,"canReleaseEscrow":false}`. Change the request ID to see a block. Use `"quality":"pending"` in a separate copy of the record to require review.

| Exit | Meaning |
|---|---|
| 0 | Request, file digest, optional size and quality decision agree. |
| 2 | Evidence is incomplete or unreadable, or the reviewer has yet to decide. |
| 3 | A check failed. Hold the artifact and inspect the reported fields. |
| 64 | Usage or acceptance record read/parse error. |

The record includes a requestId, lowercase SHA-256 digest, optional positive byte count, and quality (accepted, rejected, pending). Produce it independently from the copy that the buyer received. Authenticating the reviewer, protecting the record against replay and choosing the right business acceptance rules are caller responsibilities. File integrity alone does not establish quality or payment status.

Reads are streamed. The check rejects a final path that is a symlink or directory and compares file metadata before and after reading. Run against a private, stable local snapshot. Do not expose this CLI to untrusted path input or rely on filesystem metadata to protect against adversarial concurrent writers. Output contains only check names and decisions. It never uploads file contents, authorizes payment or releases funds.
