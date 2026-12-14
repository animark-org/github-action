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
          # api_key: ${{ secrets.ANIMARK_API_KEY }}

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

No configuration is needed: `api_url` defaults to the public endpoint, which is anonymous and rate limited per IP.

```yaml
- uses: animark-org/github-action@v1
  with:
    api_url: https://www.animark.org/api/mcp
    # api_key: ${{ secrets.ANIMARK_API_KEY }}   # only for private or higher-quota endpoints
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
| `api_key` | (none) | Sent as `Authorization: Bearer` to `api_url`. The public endpoint is anonymous and ignores it. |
| `files` | `**/*.animark,**/*.amk` | Comma or newline separated globs (`*`, `**`, `?`, `{a,b}`). Prefix with `!` to exclude. |
| `fail_on` | `error` | `error`, `warning` or `none`. |
| `comment_mode` | `always` | `always`, `changes_only` (no new comment when no diagram changed; an existing one is still refreshed) or `off`. |
| `theme` | `light` | `light` or `dark` previews. |

## Outputs

| Name | Description |
|---|---|
| `changed_diagrams_count` | Diagram files added, modified, renamed or deleted. |
| `error_count` | Error diagnostics in head revisions. |
| `warning_count` | Warning diagnostics in head revisions. |
| `gate_passed` | `true` or `false`. |
| `preview_dir` | Directory with rendered previews; empty when nothing was rendered. |

## Gate and branch protection

| `fail_on` | Job fails when |
|---|---|
| `error` | there is at least one error |
| `warning` | there is at least one error or warning |
| `none` | never because of findings |

The gate **fails closed**: with `error` or `warning`, a diagram that could not be checked (service unreachable,
rate limited, download failed, or more than 3,000 files in the pull request) also fails the job.
Re-run the job once the cause is resolved.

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

## Fork pull requests

With `pull_request`, the token of a fork PR is read-only: the gate still runs and the report goes to the job summary.
To comment on fork PRs use `pull_request_target`. That is safe for this action on its own, but do not add steps that
check out or run code from the pull request to the same job.

## Data handling and limits

- The content of changed diagrams is sent to `api_url`. Preview links carry the diagram source in the URL.
- Diagrams are limited to 100,000 characters.
- The public endpoint is rate limited per IP. The action honours `Retry-After` and backs off; a modified diagram
  costs up to four requests.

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
