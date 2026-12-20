# AniMark Architecture Diff & Lint

A GitHub Action that reviews diagrams-as-code (`.animark`, `.amk`) in pull requests:

- **Visual diff**: a single sticky PR comment with rendered Before / After previews and the source diff.
- **Architecture lint gate**: validation and anti-pattern findings as inline annotations; the job fails according to `fail_on`.

No checkout is needed: files are read through the GitHub API, and no code from the pull request is executed.

## Usage

`.github/workflows/animark.yml`:

```yaml
name: AniMark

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
          # api_key: ${{ secrets.ANIMARK_RUNNER_TOKEN }} # only for a private animark-runner

      # Optional: keep the rendered SVG / PNG files. Runs even when the gate fails.
      - uses: actions/upload-artifact@v7
        if: always() && steps.animark.outputs.preview_dir != ''
        with:
          name: animark-previews
          path: ${{ steps.animark.outputs.preview_dir }}
```

## Connecting to AniMark

The diagram source of changed files is sent to the endpoint in `api_url`, which does the parsing, linting and
rendering. Choose one of two modes.

### SaaS (default)

No configuration is needed: `api_url` defaults to the public endpoint, which is anonymous and rate limited per IP
address. It ignores `api_key`; see [Rate limits](#rate-limits).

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
          api_key: ${{ secrets.ANIMARK_RUNNER_TOKEN }} # the runner's ANIMARK_RUNNER_TOKEN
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
| `api_key` | (none) | Token for a private `animark-runner`, sent as `Authorization: Bearer` to `api_url`. The public endpoint ignores it. |
| `files` | `**/*.animark,**/*.amk` | Comma or newline separated globs (`*`, `**`, `?`, `{a,b}`). Prefix with `!` to exclude. |
| `fail_on` | `error` | `error`, `warning` or `none`. |
| `comment_mode` | `always` | `always`, `changes_only` (no new comment when no diagram changed; an existing one is still refreshed) or `off`. |
| `theme` | `light` | `light` or `dark` previews. |
| `style` | `false` | `true` also runs the visual-spec style rules. Needs AniMark MCP 2.1.0 or a newer backend; see [Style checks](#style-checks). |
| `previews` | `true` | `false` renders no Before / After previews: no `render_diagram` requests are sent and `preview_dir` stays empty. Saves requests on the rate limited public endpoint. |
| `locale` | `en` | `en` or `zh-CN`: language of the text inside previews. Sent only when set; a backend that rejects it is retried without it. |
| `on_service_error` | `fail` | `fail` or `pass`: whether diagrams that could not be checked because of the service fail the gate. See [Gate and branch protection](#gate-and-branch-protection). |

## Outputs

| Name | Description |
|---|---|
| `changed_diagrams_count` | Diagram files added, modified, renamed or deleted. |
| `error_count` | Error diagnostics in head revisions. |
| `warning_count` | Warning diagnostics in head revisions. |
| `info_count` | Info diagnostics in head revisions (they never count towards `fail_on`). |
| `unchecked_count` | Diagrams that could not be (fully) checked. |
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
problems". If it does not, the diagram is reported as not checked and the message says that AniMark MCP 2.1.0 or a
newer backend is required. With the default `style: false` the request carries no `style` argument.
Style rules report `info`, with a suggested fix and a link to the rule in the *Suggested fix* column.

To block merging, open **Settings → Branches (or Rules → Rulesets) → Require status checks to pass** and add
`Architecture lint gate` (the job `name`). Do not add a `paths:` filter to a required workflow: a skipped workflow
leaves the check pending forever. With a merge queue, add `merge_group:` to the triggers; the action passes on
non pull request events.

Findings can be suppressed with `arch-lint-disable` comments in a diagram. The comment reports how many were
suppressed, so review changes that add them.

## What the comment can show

GitHub removes inline SVG and `data:` images from comments. The **Visual Diagram Diff** section therefore links to
animated Before / After previews in AniMark Studio and shows the changed source lines. Upload `preview_dir` to keep
the image files. Very long diagrams get no preview link. When a report would exceed 58,000 characters, the largest
previews are replaced by a structural summary and diagnostics are kept.

Each run upserts that one comment, identified by a hidden marker, so re-runs do not add new ones. Diagnostics
appear both in the comment and as inline annotations on the changed files.

GitHub shows at most 10 error and 10 warning annotations per step. The action emits errors first, then warnings, then
notices, and when findings do not fit it adds a last warning saying how many are only in the comment and job summary.

## Fork pull requests

With `pull_request`, the token of a fork PR is read-only: the gate still runs and the report goes to the job summary.
To comment on fork PRs use `pull_request_target`. That is safe for this action on its own, but do not add steps that
check out or run code from the pull request to the same job.

## Data handling and limits

- The content of changed diagrams is sent to `api_url`. Preview links carry the diagram source in the URL.
- Diagrams are limited to 100,000 characters.
- A modified diagram costs up to four requests (validate, lint, render before, render after); lint is skipped for
  diagram types it does not support, and `previews: false` renders no previews.

## Rate limits

The public endpoint limits requests **per IP address** (60 per minute) and ignores `api_key`, so a key does not raise
the quota. GitHub-hosted runners share IP addresses, so other jobs can use up the allowance. The action honours
`Retry-After` and backs off; only when retries run out are the remaining diagrams reported as not checked. To avoid
that: change fewer diagrams per pull request, set `previews: false` (a modified diagram then costs two requests instead of four), set `on_service_error: pass`, or use a private `animark-runner` on a
self-hosted runner.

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
release workflow verifies the build, creates the GitHub release and moves the `vX` tag.

## License

[MIT](LICENSE)
