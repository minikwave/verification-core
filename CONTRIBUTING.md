# Contributing

Open an issue describing the use case or bug. Use synthetic data and add regression tests. Run npm run build, npm run lint and npm test. Keep the core dependency-free and provider-neutral; avoid new side effects. By contributing, you agree that your contribution may be distributed under the project's MIT license. Do not contribute code or data you lack rights to publish.

## First contribution

[Pick a task](https://github.com/minikwave/verification-core/issues/8) and name the case ID and policy you want to cover. Read the [adapter contract](conformance/post-capture-v1/README.md). A small fixture or adapter with a reproducible discrepancy is useful on its own.

In the PR, include your runtime version, the failing and passing commands, and a report generated with `--report`. Review every attachment before sharing. Keep inputs, credentials and logs out of the issue. Use [private reporting](SECURITY.md) for vulnerabilities.

Maintainers run `sh scripts/check.sh` in the Railway build. Both policies must agree between the installed package and reference. Fixture changes must explain which behavior changed and update counts in the check script.
