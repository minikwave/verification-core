# Reproduce both verification policies on Railway

A maintainer can run this check in their own Railway project and compare the result with a trusted checkout. All inputs are synthetic. No checkout credentials, wallet, payment API, model key, public domain, database or volume is required by the test code. A build can consume Railway resources. Use a disposable service and check your plan first.

## Start with the shared template

Open the [verification-core template](https://railway.com/deploy/uv7FbL) and inspect the service before starting a deployment. This is a direct share link. It does not imply marketplace verification. Select a dedicated project without shared secrets. Check for one service sourced from `minikwave/verification-core` on `main`, no variable inputs, no volumes and no public network exposure. The repository's [railway.json](../railway.json) selects the Dockerfile and disables restarts. There is no web endpoint to visit. Read the build and deployment logs, then compare the result below. Record the deployed commit because `main` can change.

To preview a dedicated service from the CLI, use the [Railway IaC template](../examples/railway-template/README.md). It follows the selected GitHub branch. For a specific reviewed commit, follow the steps below.

## Run from a reviewed revision

1. Review the public source and pin a full Git commit. Deploy the repository root as a one-off Railway service from that reviewed revision or a fork. Select the committed [railway.json](../railway.json) and [Dockerfile.railway](../Dockerfile.railway). Leave the start command unset, restart policy at NEVER and public networking off. Do not attach production variables. A clone of a fork can be checked using the same steps.
2. Confirm the deployment source SHA in the operator's Railway dashboard. Check that the build succeeded. The build installs the packed library, checks each policy against 52 cases and compares independent implementations. Look for both REPORT PASS lines and GO REPORT PASS in a fresh build. Cached build steps may omit log lines.
3. Wait for the container to exit successfully. Its output should show `verification-core PASS` with the same full SHA, then a line starting with `REPLAY_JSON `. The prefix keeps JSON visible in Railway logs. Copy that entire line to a UTF-8 file outside the checkout, without timestamps or extra fields. The checker also accepts the compact JSON alone. A local build without Git metadata prints a local label. The comparison deliberately rejects that label.

## Compare from a second machine

Use Node 22.14+ or 24 in a clean, trusted checkout of the same commit. Obtain the expected SHA independently from the reviewed source. Never take it from the report.

```sh
set -eu
test "$(git rev-parse HEAD)" = "$EXPECTED_SHA"
test -z "$(git status --porcelain)"
node scripts/railway-proof.mjs check "$EXPECTED_SHA" /private/replay-line.json
```

No npm install is needed for this comparison. The checker recomputes the synthetic replay locally, including fixture hashes, selected source hashes and each decision. It compares the compact JSON encoding and rejects missing, duplicated or modified fields. SHA-256 covers UTF-8 bytes of `JSON.stringify(replay())` without a final newline. The commit label is checked separately. A different digest, wrong commit, malformed line or failed replay returns a nonzero exit status.

The line is unsigned and anyone can generate it. A match establishes agreement on the synthetic replay only. Confirm who ran the build, its source and other test results using the original deployment record. Keep the operator-controlled build link and a subsequent rerun to document use in a team's own workflow. Use [independent order readback](../examples/partner-orders/README.md) separately for an actual order. Never include customer data in this deployment.
