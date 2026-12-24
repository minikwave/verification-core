# Run verification-core on Railway

This [Railway Infrastructure as Code](https://docs.railway.com/infrastructure-as-code/reference) template defines one service. Each deployment runs 52 synthetic cases under two policies, prints a receipt for comparison and exits. No payment key, model API, database, volume or public endpoint is needed. A passing run demonstrates reproducibility for these fixtures only.

## Preview in the Railway dashboard

Open the [shared template](https://railway.com/deploy/verification-core) to inspect the service before spending resources. Check the GitHub source and use a dedicated project with no shared secrets. Record the deployed commit and follow the [comparison guide](../../docs/railway.md#compare-from-a-second-machine) after the build. The CLI workflow below is an alternative for teams that want to inspect a configuration plan first.

## Preview in an isolated environment

Use Node 22.14+ or 24, a signed-in Railway CLI with `config plan` support (tested on 5.81.0), and access to the GitHub source. Choose an **empty, dedicated environment** with no shared credentials. Check your plan first. Builds can incur costs. Set `PROJECT` and `ENVIRONMENT` to its IDs in your shell.

```sh
git clone https://github.com/minikwave/verification-core.git
cd verification-core/examples/railway-template
npm ci --prefix . --ignore-scripts --no-audit --no-fund
railway config plan --file verification-core.ts --project "${PROJECT:?}" --environment "${ENVIRONMENT:?}" --verbose
```

Inspect [the template](verification-core.ts) before applying. Expect a single service called `verification-core`, the root [Dockerfile.railway](../../Dockerfile.railway), one replica, no public domain and restart policy `NEVER`. Stop if the plan would modify an existing service, remove a resource or attach credentials. The named partial scopes ownership. Variables are unmanaged and will not be cleared for you.

The source follows the public `main` branch. Future pushes can trigger new builds. For change control, point the source at your reviewed fork and branch before planning, or use the [reviewed revision instructions](../../docs/railway.md). The service does not depend on GitHub Actions.

## Deploy and verify

When the preview matches your intended environment, run the interactive apply and inspect the proposed changes again.

```sh
railway config apply --file verification-core.ts --project "${PROJECT:?}" --environment "${ENVIRONMENT:?}"
```

Check the deployed commit in Railway, the build reports for both policies and the successful exit. Save the full `REPLAY_JSON ` line from deployment logs. Follow [Compare from a second machine](../../docs/railway.md#compare-from-a-second-machine) using an independent checkout of that commit. Treat a missing receipt or a mismatched digest as an incomplete check.

After the trial, disconnect the GitHub source in the test service settings to prevent further automatic builds. Retain the commit, receipt and deployment link for your reviewer. Do not infer external adoption, payment settlement or delivery of real work from a synthetic run.
