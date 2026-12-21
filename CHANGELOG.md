# Changelog

This project follows [Semantic Versioning](https://semver.org/). `v1` is a floating tag that points to the newest `v1.x.y`.

## 1.1.1 - 2026-12-21

- 品牌写法统一为 Animark。

## 1.1.0 (2026-12-21)

Default behaviour is unchanged: with the new inputs left at their defaults, a workflow written for 1.0.x behaves as before
(style checks stay off, `on_service_error` is `fail`, previews are rendered, no new permission is needed).

### Added

- Input `style` (default `false`): run the style rules via `validate_dsl`. The backend is probed once with `tools/list`;
  an older one is reported as not checked instead of "no problems".
- Input `previews` (default `true`): `false` sends no `render_diagram` requests; `preview_dir` is then empty.
- Output `info_count`.
- Input `locale` (`en` | `zh-CN`) for previews; a backend that rejects it is retried once without it.
- Input `on_service_error` (`fail` | `pass`, default `fail`) and output `unchecked_count`.
- Server severities are kept: `info` findings are notices and never count towards `fail_on`; a rule's fix and docs link
  appear in the *Suggested fix* column.
- Release provenance: the release workflow attests `dist/index.js` (SLSA build provenance, `gh attestation verify`).
- `docs/RELEASE.md`, the maintainer's release checklist.

### Changed

- `api_key` now works on the public endpoint: with a valid `amk_` key requests are counted per account and plan instead
  of per IP address (60 per minute without a key). Setting the `ANIMARK_API_KEY` secret is recommended. A private
  animark-runner still takes its own token.
- The workflows pin third-party actions to commit SHAs; the release job runs with job-level permissions.
- Fewer requests: `lint_architecture` runs only for diagram types it supports, the capability probe runs once, an
  unedited rename renders once.
- At most 10 errors, 10 warnings and 10 notices are emitted as annotations (GitHub's per-step limit); a last warning
  says how many are only in the comment and job summary.
- `429` and `401` messages follow the service's error code: `anonymous_ip_limit` asks for `ANIMARK_API_KEY`;
  `plan_quota_exhausted` (a per-minute rate) is retried after `Retry-After`, then names the plan and links to the upgrade
  page; `invalid_api_key` asks to check or regenerate the key. Without a readable code the previous hint is shown (reworded: it no longer claims `api_key` is
  ignored).
- README: rate-limit rules, requests per changed file, the `on_service_error` trade-off, annotation limit and how to
  verify a release.

### Fixed

- A `429` no longer ends with advice that did not match the service (the old text promised a higher quota for
  `api_key`, then said it was ignored); the message now names the actual case, see above.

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
