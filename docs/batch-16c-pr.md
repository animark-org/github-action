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

`src/mcp-client.ts` reads `code` (top level, `error`, or `error.data`) from error bodies:

| Response | Behaviour |
|---|---|
| 429 `ANONYMOUS_RATE_LIMITED` | still retried with `Retry-After`; message tells the user to set `ANIMARK_API_KEY` |
| 429 `KEY_QUOTA_EXHAUSTED` | **not retried**, kind `plan`; message names the plan and the upgrade URL from the body (`plan`, `upgradeUrl`; the URL must be `https`, the plan is limited to `[\w .-]{1,40}`, else the pricing page; nothing else from the body is echoed) |
| 401 `INVALID_API_KEY` | not retried, kind `auth`; "check the ANIMARK_API_KEY secret or generate a new key" |
| no readable code | previous behaviour and hint. The one change: the hint no longer says "ignores api_key", which is false now |

Tests: `__tests__/mcp-client.spec.ts` (new case: all four, nested JSON-RPC form, hostile `upgradeUrl`/`plan`, retry counts);
`features.spec.ts` and `metadata.spec.ts` adjusted for the reworded hint. `dist/index.js` rebuilt.

## Verification

- `npm run typecheck`, `npm test`, `npm run build` pass; `dist/` matches the sources (`dist.spec.ts`).
- `actionlint` 1.7.12 on `ci.yml` and `release.yml`: no findings.
- Not verifiable locally: the release workflow's attestation step (needs a real tag run), and the 429/401 body shapes
  against the live endpoint (written to the stated contract; the code locations in the body are tolerant on purpose).

## Decisions to review

1. `actions/attest` instead of `attest-build-provenance` (same engine; recommended for new workflows).
2. Workflow-level permissions reduced to `{}`, job-level grants. Behaviour of the release job is otherwise unchanged.
3. `KEY_QUOTA_EXHAUSTED` is treated as a plan problem: it fails the gate even with `on_service_error: pass`, like other plan
   limits. Say if an exhausted quota should count as a service gap instead.
4. The changelog "Fixed" entry is only the misleading 429 text; the 16b behaviours are listed as Added/Changed because
   they never shipped.
5. The CHANGELOG date 2026-12-21 is the preparation date; change it to the tag date when releasing.
