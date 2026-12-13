# Project governance

This is an early-stage, maintainer-led project. The repository owner (minikwave) is responsible for acceptance of patches, compatibility decisions, tagged releases and package access. There is no foundation or independent steering committee.

- Propose policy changes in a public issue with a synthetic counterexample. Explain whether the proposed change affects permission, diagnostics or both.
- For a behavior change, include tests for the old and new case, compatibility notes and the affected profile version. Reviewers compare source and packed outputs. A green self-check does not imply adoption.
- Maintainers resolve disagreements by recording the selected behavior and rationale in the issue or pull request. If the contract cannot be resolved, keep the existing behavior pending review.
- See CONTRIBUTING.md for contribution terms and SECURITY.md for sensitive reports. Public issues should contain only synthetic evidence.
