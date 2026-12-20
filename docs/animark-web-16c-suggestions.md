# animark-web: documentation suggestions for the GitHub Action page (batch 16c)

For the animark-web clean-up pull request. **Nothing here has been changed in animark-web.** Numbers refer to the table in
`docs/ALIGN_AUDIT.md` §4. Page: `src/features/docs/data/pages/github-action.ts` (route `integrations/github-action`).
Source of truth for wording: this repository's `README.md` and `action.yml` at v1.1.0.

Do this only after `v1.1.0` and the `v1` tag are published (`docs/RELEASE.md`), so the page never describes inputs that
`@v1` does not have yet.

## A. Corrections (the page says something that is now wrong or stale)

- [ ] **#7 `api_key` description** (`github-action.ts:75`: "the public endpoint ignores it"). It no longer does. Replace
      with: "AniMark API key (`amk_...`) sent as a Bearer token. Recommended on the public endpoint: without a key requests
      are limited per IP address (60 per minute); with a valid key they are counted per account and plan. A private
      `animark-runner` takes its own token. Store it as the `ANIMARK_API_KEY` secret."
- [ ] **#6 Main example**: add `api_key: ${{ secrets.ANIMARK_API_KEY }}` (not commented out) and `style: true` as in the README.
- [ ] **#4 `actions/upload-artifact@v4`** (`github-action.ts:28`) → `@v7`, as in the README example. (If the page
      examples are checked by `DocsExamples.spec.ts`, keep `animark-org/github-action@v1`.)
- [ ] **#5 Example job settings**: add the `concurrency` block (`group: animark-${{ github.event.pull_request.number }}`,
      `cancel-in-progress: true`) and `timeout-minutes: 15`.
- [ ] **#10 Private runner example**: use the README's `runs-on: self-hosted`, an `https://` internal URL and the
      `NODE_EXTRA_CA_CERTS` note; mention that `http` is accepted only for `localhost` / `127.0.0.1`, so a reader does not
      copy `http://` for an internal host.
- [ ] **Capability copy** (`src/config/product-capabilities.ts:20`, `src/features/docs/data/home.ts:30`, `install.ts:40-47`,
      `signature-features.ts:349-351`, `docs/integrations.json:60-70`): re-read for claims about quota or `api_key`; only
      change a sentence if it says the key is ignored or does not raise limits.

## B. Inputs and outputs (new in 1.1.0)

- [ ] **Inputs table** (`github-action.ts:70-76`, 7 rows today). Add:
  - `style` (default `false`): visual-spec style rules, findings are `info` and never fail the gate; needs MCP 2.1.0 or a
    newer backend. Say why it is off by default (existing workflows would suddenly show new findings).
  - `previews` (default `true`): `false` renders no before/after previews, saves requests, `preview_dir` stays empty.
  - `locale` (`en` | `zh-CN`, default `en`): language of text inside previews.
  - `on_service_error` (`fail` | `pass`, default `fail`): what happens to diagrams that could not be checked because of the
    service; trade-off in one sentence (`pass` keeps merges unblocked during an outage but lets unchecked diagrams through).
- [ ] **#8 `files`**: add the glob syntax (`*`, `**`, `?`, `{a,b}`; `!` excludes; comma or newline separated).
- [ ] **#9 `comment_mode`**: add the meaning of `changes_only` (no new comment when no diagram changed; an existing one is
      still refreshed) and `off` (no comment at all).
- [ ] **#1 Outputs table (missing)**: add all seven: `changed_diagrams_count`, `error_count`, `warning_count`,
      `info_count`, `unchecked_count`, `gate_passed`, `preview_dir`. Copy descriptions from `action.yml`. Link the
      `preview_dir` example already on the page (`github-action.ts:29`) to this table.

## C. New sections

- [ ] **#2 Rate limits (missing)**: 60 requests per 60 seconds per IP without a key; with a valid `api_key`, per account
      and plan; private runner has no shared limit. Include the "requests per changed file" table (added 3, modified 4,
      deleted 1, `previews: false` 2, `style: true` +1 per run). Explain the `429` codes (`anonymous_ip_limit`,
      `plan_quota_exhausted`; both per-minute and retried) and `401 invalid_api_key`, and the ordered list of remedies (key first). Link to the
      pricing page for plan quotas; do **not** copy plan numbers into the Action page.
- [ ] **#3 Fork pull requests**: replace the one-liner (`github-action.ts:83-84`) with the README section: read-only token
      under `pull_request`, report goes to the job summary; comment via `pull_request_target`, and do not check out or run
      pull request code in the same job.
- [ ] **#14 Gate**: add the `fail_on` table, "fails closed" including more than 3,000 files, `info` never counts, and the
      `on_service_error` behaviour (what still fails).
- [ ] **#15 Merge queue**: add `merge_group:` to the triggers and say the action passes on non pull request events.
- [ ] **#13 What the comment can show**: GitHub strips inline SVG and `data:` images, hence the Studio links;
      58,000-character limit; one sticky comment per PR (hidden marker).
- [ ] **Annotation limit** (new, same section): 10 error + 10 warning annotations per step, shared by the whole PR; the
      rest is only in the comment and job summary, and the action says how many.
- [ ] **#16 Limits**: diagram up to 100,000 characters.
- [ ] **#11 Private runner previews**: no preview links unless the runner's `ANIMARK_STUDIO_URL` is set; the comment then
      says "too large for a preview link".
- [ ] **#12 Data handling**: add that the PR comment, the job summary and any uploaded `preview_dir` artifact are stored by
      GitHub.
- [ ] **Verifying a release** (new): `gh attestation verify dist/index.js --repo animark-org/github-action`, copy from the
      README.

## D. Repository and process

- [ ] **#19 Version drift**: `packages/github-action/package.json` in animark-web is `1.0.0`; the standalone repository
      is `1.1.0`. Decide who is the source: either remove the monolith copy and `packages/github-action/scripts/sync-public-repo.sh`,
      or make the sync one-way from the standalone repository. Otherwise the next sync overwrites 1.0.1/1.1.0 with 1.0.0.
- [ ] **#17, #18** already consistent (7 input names/defaults, `@v1`): after section B, update the page's input/output
      list assertions (if any test counts inputs) from 7 to 11.
- [ ] Docs tests: `DocsExamples.spec.ts:119` forces `@v1` references; keep it, and add a check that every input named in
      `action.yml` of this repository appears on the page (a copy of the check in this repo's `__tests__/metadata.spec.ts`).
- [ ] Marketplace (once listed): link `https://github.com/marketplace/actions/animark-architecture-diff-lint` from the
      page header.
