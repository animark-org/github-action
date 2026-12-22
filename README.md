# Animark Architecture Diff & Lint

A GitHub Action that reviews diagrams-as-code (`.animark`, `.amk`) in pull requests:

- **Visual diff**: a single sticky PR comment with rendered Before / After previews and the source diff.
- **Architecture lint gate**: validation and anti-pattern findings as inline annotations; the job fails according to `fail_on`.

No checkout is needed: files are read through the GitHub API, and no code from the pull request is executed.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/animark-org/github-action/main/assets/readme/hero-dark.png">
  <img alt="CI/CD pipeline flowchart drawn from an .animark file" src="https://raw.githubusercontent.com/animark-org/github-action/main/assets/readme/hero-light.png" width="420">
</picture>

*A diagram of the kind the action checks ([source](assets/readme/hero.animark), fictional example).*

## Usage

`.github/workflows/animark.yml`:

```yaml
name: Animark

on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

concurrency:
  group: animark-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  diagrams:
    name: Architecture lint gate
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: animark-org/github-action@v1 # pin a tag or commit SHA
        id: animark
        with:
          files: '**/*.animark,**/*.amk'
          fail_on: error
          comment_mode: changes_only
          theme: light
          style: true # also run the style rules (off by default, see "Style checks")
          api_key: ${{ secrets.ANIMARK_API_KEY }} # recommended: counts requests per account, not per shared IP

      # Optional: keep the rendered SVG / PNG files. Runs even when the gate fails.
      - uses: actions/upload-artifact@v7
        if: always() && steps.animark.outputs.preview_dir != ''
        with:
          name: animark-previews
          path: ${{ steps.animark.outputs.preview_dir }}
```

## Connecting to Animark

The diagram source of changed files is sent to the endpoint in `api_url`, which does the parsing, linting and
rendering. Choose one of two modes.

### SaaS (default)

`api_url` defaults to the public endpoint. It works without configuration, but then requests are limited per IP
address, and GitHub-hosted runners share addresses. **Create an Animark API key (`amk_...`), store it as the repository
secret `ANIMARK_API_KEY` and pass it as `api_key`**: the endpoint then counts requests per account and plan, regardless
of the runner's IP. See [Rate limits](#rate-limits).

```yaml
- uses: animark-org/github-action@v1
  with:
    api_url: https://www.animark.org/api/mcp
```

### Private `animark-runner` in your VPC

Run the job on a self-hosted runner that can reach your `animark-runner`:

```yaml
jobs:
  diagrams:
    name: Architecture lint gate
    runs-on: self-hosted
    steps:
      - uses: animark-org/github-action@v1
        env:
          NODE_EXTRA_CA_CERTS: /etc/ssl/corp-ca.pem # only with a private certificate authority
        with:
          api_url: https://animark-runner.corp.example.com/api/mcp
          api_key: ${{ secrets.ANIMARK_RUNNER_TOKEN }} # a private runner uses its own token (ANIMARK_RUNNER_TOKEN)
```

`api_url` must use `https`; plain `http` is accepted only for `localhost` and `127.0.0.1`.

- A runner returns no preview links unless its `ANIMARK_STUDIO_URL` points to an internal Studio, because a link
  carries the whole diagram source. The comment then shows the size and the source diff, with the note
  "too large for a preview link" in place of the link.
- The pull request comment and job summary contain changed diagram lines and are stored by GitHub. So are the
  previews if you upload `preview_dir` as an artifact. Use `comment_mode: off` to post no comment.

## Inputs

| Name | Default | Description |
|---|---|---|
| `github_token` | `${{ github.token }}` | Reads PR files and writes the comment. |
| `api_url` | `https://www.animark.org/api/mcp` | Stateless MCP endpoint. Must be `https` (`http` is accepted for localhost only). |
| `api_key` | (none) | Sent as `Authorization: Bearer` to `api_url`. On the public endpoint an Animark API key (`amk_...`, recommended, secret `ANIMARK_API_KEY`) is counted per account and plan; without one the limit is per IP address. A private `animark-runner` takes its own token. |
| `files` | `**/*.animark,**/*.amk` | Comma or newline separated globs (`*`, `**`, `?`, `{a,b}`). Prefix with `!` to exclude. |
| `fail_on` | `error` | `error`, `warning` or `none`. |
| `comment_mode` | `always` | `always`, `changes_only` (no new comment when no diagram changed; an existing one is still refreshed) or `off`. |
| `theme` | `light` | `light` or `dark` previews. |
| `style` | `false` | `true` also runs the visual-spec style rules (findings are `info` and never fail the gate). Off by default so that existing workflows see no new findings after upgrading. Needs Animark MCP 2.1.0 or a newer backend; see [Style checks](#style-checks). |
| `previews` | `true` | `false` renders no Before / After previews: no `render_diagram` requests are sent and `preview_dir` stays empty. Saves requests on the rate limited public endpoint. |
| `locale` | `en` | `en` or `zh-CN`: language of the text inside previews. Sent only when set; a backend that rejects it is retried without it. |
| `on_service_error` | `fail` | `fail` or `pass`: whether diagrams that could not be checked because of the service (timeout, rate limit, 5xx) fail the gate. `fail` is the safe default; `pass` trades certainty for availability. See [Gate and branch protection](#gate-and-branch-protection) and [Rate limits](#rate-limits). |

## Outputs

| Name | Description |
|---|---|
| `changed_diagrams_count` | Diagram files added, modified, renamed or deleted. |
| `error_count` | Error diagnostics in head revisions. |
| `warning_count` | Warning diagnostics in head revisions. |
| `info_count` | Info diagnostics in head revisions (they never count towards `fail_on`). |
| `unchecked_count` | Diagrams that could not be (fully) checked (service errors, unsupported style checks, failed downloads). |
| `gate_passed` | `true` or `false`. |
| `preview_dir` | Directory with rendered previews; empty when nothing was rendered (for example with `previews: false`). |

## Gate and branch protection

| `fail_on` | Job fails when |
|---|---|
| `error` | there is at least one error |
| `warning` | there is at least one error or warning |
| `none` | never because of findings |

Findings keep the severity the server gives them: `error`, `warning` or `info`. `info` findings (the style rules)
appear as notices and with 🔵 in the comment, and never count towards `fail_on`.

The gate **fails closed**: with `error` or `warning`, a diagram that could not be checked (service unreachable,
rate limited, download failed, or more than 3,000 files in the pull request) also fails the job.
Re-run the job once the cause is resolved.

With `on_service_error: pass`, diagrams that could not be checked **because of the service** (unavailable, timed out,
rate limited, or style checks the backend cannot run) no longer fail the gate. They are never hidden: the comment and
job summary say "N diagram(s) were not checked", and the output `unchecked_count` holds N. Problems in the diagram
itself (parse errors, too large), a failed download, and misconfiguration (`401`/`403`, plan limits) always follow
`fail_on`.

### Style checks

`style: true` calls `validate_dsl` with `style: true`. The action first asks the backend (`tools/list`, once per run)
whether it supports the option, because an older backend would ignore it and the result would look like "no style
problems". If it does not, the diagram is reported as not checked and the message says that Animark MCP 2.1.0 or a
newer backend is required. With the default `style: false` the request carries no `style` argument and no extra
request is made.

The default is `false` because the style rules are opinionated and would add findings (and one `tools/list` request) to
every existing workflow on upgrade. The recommended example above turns them on; they are `info` only, so enabling
them cannot block a merge.
Style rules report `info`, with a suggested fix and a link to the rule in the *Suggested fix* column.

To block merging, open **Settings → Branches (or Rules → Rulesets) → Require status checks to pass** and add
`Architecture lint gate` (the job `name`). Do not add a `paths:` filter to a required workflow: a skipped workflow
leaves the check pending forever. With a merge queue, add `merge_group:` to the triggers; the action passes on
non pull request events.

Findings can be suppressed with `arch-lint-disable` comments in a diagram. The comment reports how many were
suppressed, so review changes that add them.

## What the comment can show

GitHub removes inline SVG and `data:` images from comments. The **Visual Diagram Diff** section therefore links to
animated Before / After previews in Animark Studio and shows the changed source lines. Upload `preview_dir` to keep
the image files. Very long diagrams get no preview link. When a report would exceed 58,000 characters, the largest
previews are replaced by a structural summary and diagnostics are kept.

Each run upserts that one comment, identified by a hidden marker, so re-runs do not add new ones. Diagnostics
appear both in the comment and as inline annotations on the changed files.

**Annotation limit.** GitHub shows at most 10 error and 10 warning annotations per step, and this action runs as one
step for the whole pull request, so the limit is shared by all files. The action emits errors first, then warnings, then
notices (at most 10 of each; room is kept for the gate verdict), and when findings do not fit it adds a last warning
saying how many are only in the comment and job summary. The comment and job summary always list every finding. The
action uses workflow commands, not the Checks API, so it needs no `checks: write` permission and works on fork pull requests.

## Fork pull requests

With `pull_request`, the token of a fork PR is read-only: the gate still runs and the report goes to the job summary.
To comment on fork PRs use `pull_request_target`. That is safe for this action on its own, but do not add steps that
check out or run code from the pull request to the same job.

## Data handling and limits

- The content of changed diagrams is sent to `api_url`. Preview links carry the diagram source in the URL.
- Diagrams are limited to 100,000 characters.
- Requests per changed diagram: see the table under [Rate limits](#rate-limits).

## Rate limits

The public endpoint (`https://www.animark.org/api/mcp`) limits requests as follows:

- **Without an API key**: per IP address, **60 requests per 60 seconds** (a fixed window; every request counts, also
  ones that fail). GitHub-hosted runners share IP addresses, so other repositories' jobs can use up your allowance.
- **With a valid `api_key` (`amk_...`)**: requests are counted per account and plan, so a shared IP no longer matters.
  Set `ANIMARK_API_KEY` as a repository or organization secret and pass it as `api_key`. This is the first thing to try
  when you see rate limits.
- A **private `animark-runner`** uses its own token (`api_key`) and has no shared limit.

Requests per changed diagram file:

| Change | Requests |
|---|---|
| added | 3: validate, lint, render |
| modified or renamed (valid) | 4: validate, lint, render before, render after |
| modified or renamed, type has no architecture lint (sequence, ER, ...) | 3 |
| renamed without edits | 3 (one render serves both sides) |
| deleted | 1: render before |
| any change with `previews: false` | 2 (validate, lint; no renders) |
| `style: true` | +1 per run (`tools/list`), not per file |

So without a key, about 15 modified diagrams already use a whole minute's allowance, and fewer when the IP is shared.
The action honours `Retry-After` and makes up to four attempts per call, waiting between them, so a short burst only makes the job slower.
Only when retries run out are the remaining diagrams reported as **not checked**, and with the default
`on_service_error: fail` that fails the gate.

The service's `429` response says which case you are in: `anonymous_ip_limit` (no key was sent: configure
`ANIMARK_API_KEY`) or `plan_quota_exhausted` (the key's plan allows only so many requests per minute: the message names
the plan and links to the upgrade page). Both are per-minute rates, so the action waits for `Retry-After` and retries;
only if the limit is still reached after four attempts is the diagram reported as not checked (and `on_service_error`
decides). A `401` with `invalid_api_key` means the secret is wrong, revoked or expired; generate a new key.

To reduce the risk, in this order:

1. Set `api_key` from `ANIMARK_API_KEY`.
2. Set `previews: false` (a modified diagram then costs two requests instead of four).
3. Change fewer diagrams per pull request, or narrow `files`.
4. Use a private `animark-runner` on a self-hosted runner.
5. Set `on_service_error: pass`, with this trade-off: a service outage or rate limit then no longer blocks merging, so
   a diagram with errors can be merged unchecked. Those diagrams are never hidden (the comment, the job summary, a
   `[ANIMARK_UNCHECKED]` warning annotation and `unchecked_count` all report them), but nothing stops the merge. Keep
   `fail` where the gate is a required check you rely on; use `pass` where an occasional unchecked diagram is
   acceptable. Parse errors, `401`/`403`, plan limits and misconfiguration always fail regardless.

## Verifying a release

Releases are built by the [release workflow](.github/workflows/release.yml), which attests the build provenance of
`dist/index.js` (the file the action runs) with [GitHub artifact attestations](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations/using-artifact-attestations-to-establish-provenance-for-builds)
(SLSA provenance, signed through Sigstore). To check that the file you are running was built from this repository by that
workflow, fetch the release tag you use (replace `vX.Y.Z`) and verify it with the [GitHub CLI](https://cli.github.com/):

```bash
git clone --depth 1 --branch vX.Y.Z https://github.com/animark-org/github-action.git
gh attestation verify github-action/dist/index.js --repo animark-org/github-action
```

Verification fails if `dist/index.js` differs from what the workflow built. Pin the action to a full commit SHA in your
own workflow if you want a reference that cannot move; the floating `v1` tag moves with each `v1.x.y`. Provenance
attestations exist for releases from `v1.1.0` on.

## Development

Node.js 24 or later.

```bash
npm ci
npm run typecheck
npm test
npm run build     # bundles src/ into dist/index.js; commit the result
```

`dist/index.js` is what the action executes, so it is committed and CI rejects a stale one. The bundle has no
third-party runtime dependencies. To check the client against a live endpoint:

```bash
ANIMARK_CONTRACT_URL=https://www.animark.org/api/mcp npx vitest run __tests__/contract.spec.ts
```

To release, set the version in `package.json` and `CHANGELOG.md`, merge to `main`, then push a `vX.Y.Z` tag. The
release workflow verifies the build, attests it, creates the GitHub release and moves the `vX` tag. See
[docs/RELEASE.md](docs/RELEASE.md).

## License

[MIT](LICENSE)
