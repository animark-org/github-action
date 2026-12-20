# Batch 16b: GitHub Action feature alignment (targets v1.1.0)

Implements the decisions of `docs/ALIGN_AUDIT.md` (batch 16a, branch `redesign/batch-16a-audit`): style checks stay off by
default, `on_service_error` defaults to `fail`, no existing input changes its default behaviour.

## New inputs and outputs

| | Default | Behaviour |
|---|---|---|
| `style` | `false` | `true` sends `style: true` to `validate_dsl`. Backend support is probed with `tools/list` (`validate_dsl.inputSchema.properties.style`), once per run. An older backend is **not** sent the argument; the diagram is reported as *not checked* with "needs AniMark MCP 2.1.0 or a newer backend". Other checks and previews still run. With `false` the request carries no `style` key and no probe is made. |
| `locale` | `en` (not sent) | `en` or `zh-CN` (the server's `z.enum`; `zh-TW` is rejected at input time). Sent to `render_diagram` only when set. If the backend rejects it (HTTP 400/422, JSON-RPC -32601/-32602) the render is retried once without it, and the rest of the run stops sending it. |
| `on_service_error` | `fail` | `pass`: diagrams unchecked because of the service (timeout, network, 429, 5xx / server-reported error, bad response, style unsupported) do not fail the gate. |
| `previews` | `true` | `false` renders no previews: no `render_diagram` requests, `preview_dir` empty. |
| output `unchecked_count` | | Number of diagrams not (fully) checked, whichever way the gate went. |
| output `info_count` | | Number of info diagnostics in head revisions. |

### `on_service_error: pass`: what still fails
Parse errors and too-large diagrams (always `fail_on`), a failed file download, `401`/`403`, plan limits and
`api_url` misconfiguration, and the truncation of PRs with more than 3,000 files. Unchecked diagrams are never
hidden: the comment header (bold, with the gate cell showing "⚠️ N not checked") and the job summary say
"N diagram(s) were not checked" and how many the gate ignored; every one also gets a `[ANIMARK_UNCHECKED]` warning
annotation.

## Severity
The server's `severity` (`error` / `warning` / `info`) is kept (`DslIssue` now carries `severity`, `fix`, `docs`).
Engine warnings have none and stay `warning`. `info` is a `::notice` annotation, shows as 🔵 info in the comment,
and is excluded from `warning_count` and `fail_on` (also with `fail_on: warning`). A rule's `fix` and a docs link
(https only) fill the *Suggested fix* column.

## Fewer requests (per-IP limit, ALIGN_AUDIT §1)
Public requests per changed diagram (asserted in `__tests__/features.spec.ts`):

| Change | Before | Now |
|---|---|---|
| added | 3 | 3 |
| modified | 4 | 4 |
| modified, type `lint_architecture` does not support (sequence, er, ...) | 4 | **3** |
| rename without edits | 4 | **3** (one render serves both sides) |
| any change with `previews: false` | 3-4 | **2** (no `render_diagram` request, `preview_dir` empty) |
| any change with `comment_mode: off` | unchanged | unchanged (previews are still rendered and `preview_dir` is still written) |
| `style: true` | n/a | +1 per **run** (`tools/list`), not per file |

`lint_architecture` is called for architecture, c4*, component, deployment and flowchart (the list in the server's tool
description) and for an unknown type, where the server decides.

Rate-limit messages no longer suggest "set api_key for a higher quota" (the public endpoint ignores it). The 429 error,
a line at the top of the comment, and a new README section say: the public endpoint limits per IP address, hosted
runners share addresses, and the options are fewer diagrams per PR, `previews: false`, `on_service_error: pass`, or a private
animark-runner. `api_key` is described as "Token for a private animark-runner; the public endpoint ignores it"
in `action.yml` and README.

## Annotation limit (ALIGN_AUDIT §3)
Still workflow commands, no Checks API, no new permission. Annotations from the whole run are collected and emitted
errors first, then warnings, then notices: at most 10 each, with a slot held back for the gate verdict (`::error`) and
for a "could not comment" warning. When findings do not fit, the last annotation is a warning
"AniMark: N more finding(s) not shown as annotations ...", and the comment and job summary carry the same note. The
comment and summary always list every finding.

## Tests
`__tests__/features.spec.ts` (45 cases): style off/on, probing once, legacy backend (no `style` sent, unchecked, still
renders), backend without `tools/list`; severity and gate math; locale validation, sending, rejection + single retry;
`on_service_error` fail/pass for timeout, 429, 503, network, and the cases that must still fail; rate-limit wording;
request counts for each change type; annotation limits. `metadata.spec.ts` now also checks that README input and
output tables match `action.yml` (names and defaults) and that no "higher quota" promise remains. `dist.spec.ts`
(and CI's `git diff --exit-code dist/`) confirm the bundle matches the sources.

## Verification
`npm run typecheck`, `npm test` (90 passed, 1 skipped: the opt-in live contract test), `npm run build`; `dist/index.js` committed.

## Decisions to review
1. **Style unsupported + `on_service_error: pass`**: counted as a service-side gap, so it passes (and is reported).
   With `fail` it blocks, as the batch brief requires ("not a zero-warning pass"). ALIGN_AUDIT suggested "not counted
   towards the gate" for this case; say if you prefer that.
2. `previews` (default `true`) is the switch for skipping renders. `comment_mode: off` keeps rendering, so artifact-only setups still work.
3. `locale` is sent only when set; the default `en` is the server's own.
4. `info_count` is a new output: the number of info diagnostics; they never count towards `fail_on`.

## Not in this batch
Docs site updates (ALIGN_AUDIT §4), Marketplace, SHA-pinning of workflow actions, version bump / tag / release.
`CHANGELOG.md` has an "Unreleased" section; the version in `package.json` is unchanged.

## Note
`docs/ALIGN_AUDIT.md` exists only on `redesign/batch-16a-audit`, not on `origin/main`; this branch was cut from
`origin/main` (`cb5267d`) as instructed and read the audit from the 16a worktree.
