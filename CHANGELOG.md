# Changelog

This project follows [Semantic Versioning](https://semver.org/). `v1` is a floating tag that points to the newest `v1.x.y`.

## Unreleased

### Added

- Input `style` (default `false`): run the style rules via `validate_dsl`. The backend is probed once with `tools/list`;
  an older one is reported as not checked instead of "no problems".
- Input `previews` (default `true`): `false` sends no `render_diagram` requests; `preview_dir` is then empty.
- Output `info_count`.
- Input `locale` (`en` | `zh-CN`) for previews; a backend that rejects it is retried once without it.
- Input `on_service_error` (`fail` | `pass`, default `fail`) and output `unchecked_count`.
- Server severities are kept: `info` findings are notices and never count towards `fail_on`; a rule's fix and docs link
  appear in the *Suggested fix* column.

### Changed

- Fewer requests: `lint_architecture` runs only for diagram types it supports, the capability probe runs once, an
  unedited rename renders once.
- At most 10 errors, 10 warnings and 10 notices are emitted as annotations (GitHub's per-step limit); a last warning
  says how many are only in the comment and job summary.
- Rate limit messages explain that the public endpoint limits per IP address and ignores `api_key`. The
  "set api_key for a higher quota" advice is gone; `api_key` is documented as the token of a private animark-runner.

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
