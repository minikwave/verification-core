# Roadmap

Track work in [the contributor checklist](https://github.com/minikwave/verification-core/issues/8). The core stays dependency-free. Adapters and optional integrations live outside the core decision function.

## Available now

- Deterministic decisions and a separate SQLite entry point for durable recovery.
- Synthetic fixtures for 16 amount cases, 16 binding cases and 20 reuse scenarios. Both policies run against an installed package and an independent TypeScript reference.
- Shareable reports with case IDs, policy, fixture and runner hashes. See [the protocol](conformance/post-capture-v1/README.md).

## Next independent contribution

1. Wrap an existing tool in a small stdin/stdout adapter. Run all suites twice, once per policy.
2. Report the first divergent case ID, runtime version and expected behavior. Add a minimal synthetic regression. Another person should reproduce it from a clean checkout.
3. Test declarations from an installed package and document runtime support for each entry point before a release candidate. Keep provider examples optional.

## Release decision

Review the packed contents, dependency surface, compatibility and security guidance. Publish only after a maintainer verifies ownership, release access and an independent replay. Experimental results do not certify payment processing. Longer-term candidates include SDK examples and provenance interfaces.
