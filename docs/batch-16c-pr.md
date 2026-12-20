# Batch 16c: GitHub Action release preparation (v1.1.0)

Nothing is pushed, tagged or published by this batch. The steps for the maintainer are in `docs/RELEASE.md`.

## What changed

1. **Pinned SHAs** (`ci.yml`, `release.yml`): `actions/checkout@3d3c42e5… # v7.0.1`, `actions/setup-node@8fccf151… # v7.2.0`
   (both resolved with `gh api` to the latest release, annotated tag peeled to the commit).
2. **Provenance**: `release.yml` attests `dist/index.js` with `actions/attest@1e69f48a… # v4.2.2`
   (`actions/attest-build-provenance` v4 is a wrapper for it and recommends `actions/attest` for new workflows).
   Workflow-level `permissions: {}`; the job has `contents: write`, `id-token: write`, `attestations: write`,
   `artifact-metadata: write`, each commented. The README has a "Verifying a release" section (`gh attestation verify`).
3. **README**: new inputs/outputs (`style`, `locale`, `on_service_error`, `unchecked_count`; `previews` and `info_count`
   from 16b are kept); rate limits (per IP, 60 per 60 s; per account with an API key); requests per changed file;
   shared IP risk and the ordered remedies including the `on_service_error` trade-off; `style: true` in the recommended
   example and why it is off by default; annotation limit.
4. **Version**: `package.json` and lockfile 1.1.0; CHANGELOG "Unreleased" renamed to 1.1.0 with Added / Changed / Fixed
   and a statement that default behaviour is unchanged.
5. **`docs/RELEASE.md`**: ordered maintainer steps (tag, check `v1` moved, Marketplace, `@v1` test-repository checklist).
6. **`docs/animark-web-16c-suggestions.md`**: checklist for the animark-web clean-up PR, item by item from ALIGN_AUDIT §4.

## API key and error codes (follow-up constraints for this batch)

The public endpoint now recognises `amk_` keys (animark-web batch 17b). So `api_key` is documented as: recommended on the
public endpoint (counted per account and plan; without a key per IP, 60 per minute), and the token of a private runner.
`README`'s "Rate limits" lists configuring `ANIMARK_API_KEY` first. `action.yml` says the same.

`src/mcp-client.ts` reads the error body (`errorBody`, `send`):

| Response | Behaviour |
|---|---|
| 429 `anonymous_ip_limit` | retried per `Retry-After` (4 attempts), then `rate-limit`; message tells the user to set `ANIMARK_API_KEY` |
| 429 `plan_quota_exhausted` | **retried per `Retry-After`** exactly like the anonymous one (the 17b quota is a per-minute rate); when the retries run out the diagram is `unchecked` with kind `quota`, a service failure, so `on_service_error: pass` lets it through and `fail` blocks. The message names the plan (`Free` / `Pro` / `Team`) and gives `upgradeUrl` (https only, else the pricing page) |
| 401 `invalid_api_key` | not retried, kind `auth`; "check the ANIMARK_API_KEY secret or generate a new key" |
| no readable code | previous behaviour and hint. The one change: the hint no longer says "ignores api_key" |

The comment's top-line IP hint appears only for the `rate-limit` kind, so a keyed-quota failure does not tell the user about
shared IPs.

### Check against the server (animark-web `origin/main`, read with `git show`, nothing run there)

| Item | Server | Reader |
|---|---|---|
| body shape | `mcpErrorBody` builds `{ jsonrpc, id, error: { code: -32000, message }, code, message, scope, plan, limit, remaining, retryAfter, resetAt, upgradeUrl }`: `src/server/mcp/quota.ts:65-80` | `code`, `plan`, `upgradeUrl` are read from the top level; `error.code` is the number -32000, so only string values count (nested `error` / `error.data` is tolerated, harmless) |
| **code values** | lower case snake_case: `anonymous_ip_limit` (`quota.ts:111`), `plan_quota_exhausted` (`:230`), `invalid_api_key` (`:131`); also `abuse_limit` (429, `:214`), `account_suspended` (403, `:209`), `quota_unavailable` (503, `:187`, `:244`) | **was wrong**: the first version of this batch matched `ANONYMOUS_RATE_LIMITED`, `KEY_QUOTA_EXHAUSTED`, `INVALID_API_KEY` (names from the brief), which the server never sends. Fixed to the server's values; tests use the real bodies |
| `plan` | `free` / `pro` / `team` (`quota.ts:20`, `:233`), `null` for anonymous and 401 (`:114`, `:134`) | mapped to `Free` / `Pro` / `Team`; anything else is not echoed |
| `upgradeUrl` | `<SITE_URL>/pricing` for anonymous and quota (`:118`, `:237`), `null` for 401 (`:138`) | https URLs only, else the pricing page |
| `retryAfter` | in the body (`:57`, `:76`) **and** the `Retry-After` header on 429 and 503 (`:97`) | the header is used (already the client's logic); the body field is not needed |
| 401 | only with `MCP_STRICT_KEYS` on (`:40-44`, `:167`); with it off (the default) an invalid key is **silently treated as anonymous** (`:168-170`) | the 401 message applies when strict mode is on; otherwise the user will meet the anonymous 429 instead |
| route | `route.ts:27-30` returns the decision response unchanged | no extra wrapping |
| tests | `route-quota.spec.ts:55-60` (anonymous body), `:109` (401), `:172-202` (quota for free/pro/team), `:229` (abuse), `:263`, `:283` | the same shapes are used in `__tests__/mcp-client.spec.ts` |

Not handled specially: `abuse_limit` 429 (generic retry with the generic hint, the message in the body is not shown),
`quota_unavailable` 503 (retried as a server error), `account_suspended` 403 (generic key hint).

Tests: `__tests__/mcp-client.spec.ts` (all codes, 4 attempts, the `Retry-After` waits 7 s x 3, a retry that succeeds, hostile
`upgradeUrl` / `plan`, no code) and `__tests__/features.spec.ts` (a quota that stays exhausted: gate fails with
`fail`, passes with `on_service_error: pass`, `unchecked_count` 1 in both). `dist/index.js` rebuilt.

## Verification

- `npm run typecheck`, `npm test`, `npm run build` pass; `dist/` matches the sources (`dist.spec.ts`).
- `actionlint` 1.7.12 on `ci.yml` and `release.yml`: no findings.
- Not verifiable locally: the release workflow's attestation step (needs a real tag run). The 429/401 bodies were checked against the
  animark-web source, not against the live endpoint.

## Decisions to review

1. `actions/attest` instead of `attest-build-provenance` (same engine; recommended for new workflows).
2. Workflow-level permissions reduced to `{}`, job-level grants. Behaviour of the release job is otherwise unchanged.
3. The changelog "Fixed" entry is only the misleading 429 text; the 16b behaviours are listed as Added/Changed because
   they never shipped.
4. The CHANGELOG date 2026-12-21 is the preparation date; `docs/RELEASE.md` step 0 says to set it to the tag day (separate commit to `main` first).
