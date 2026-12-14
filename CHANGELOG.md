# Changelog

This project follows [Semantic Versioning](https://semver.org/). `v1` is a floating tag that points to the newest `v1.x.y`.

## 1.0.1 (unreleased)

### Fixed

- A `403` with `SSO_REQUIRED` now explains that the organization enforces SSO and a new API token is needed,
  instead of only suggesting to check `api_key`.

### Changed

- The repository now contains the TypeScript sources, tests and build, with CI and release workflows.
- The action author is `Animark Ops`.
- Documented the SaaS and private `animark-runner` configurations.

## 1.0.0 (2026-12-14)

- First release: visual diagram diff comment on pull requests and an architecture lint gate.
