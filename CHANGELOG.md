# Changelog

This project follows [Semantic Versioning](https://semver.org/). `v1` is a floating tag that points to the newest `v1.x.y`.

## 1.0.1 (2026-12-16)

### Security

- Annotations, log lines, the job summary and the pull request comment now redact `amk_...` keys and `Bearer ...`
  credentials; network error text is redacted too. `api_key` was already registered with `::add-mask::`.

### Fixed

- `402` and the plan codes `FREE_PROJECT_LIMIT_REACHED` / `TEAM_SUBSCRIPTION_REQUIRED` (on any status) are no longer
  retried and point to https://www.animark.org/pricing.
- `401` / `403` and `429` messages name the `ANIMARK_API_KEY` secret.
- The request timeout is now 60 s (was 30 s).

- A `403` with `SSO_REQUIRED` now explains that the organization enforces SSO and a new API token is needed,
  instead of only suggesting to check `api_key`.

### Changed

- The repository now contains the TypeScript sources, tests and build, with CI and release workflows.
- The action author is `Animark Ops`.
- Documented the SaaS and private `animark-runner` configurations.

## 1.0.0 (2026-12-14)

- First release: visual diagram diff comment on pull requests and an architecture lint gate.
