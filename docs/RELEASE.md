# Releasing v1.1.0 (checklist for the maintainer)

Everything below is done by a person with admin rights on `animark-org/github-action`. Nothing here has been done yet:
the 16c batch only prepares the repository.

## 0. Before the tag

0. **CHANGELOG date**: the `## 1.1.0 (...)` heading carries the preparation date. Set it to the day you push the tag. If it
   needs changing, commit that single change to `main` first (its own commit and pull request), then tag that commit.

1. Merge the 16c pull request (and make sure the 16b pull request is merged) into `main`.
2. Check out the merge commit locally and confirm it is what you want to release:
   ```bash
   git fetch origin && git checkout main && git pull --ff-only
   npm ci && npm run typecheck && npm test && npm run build && git diff --exit-code dist/
   node -p 'require("./package.json").version'   # must print 1.1.0
   ```
3. Confirm the repository allows what the release workflow does: Actions are enabled; **Settings → Actions → General →
   Workflow permissions** does not need changing (the workflow sets its own job permissions); artifact attestations are
   available because the repository is public.
4. Confirm `main` has no ruleset that blocks the workflow's force-push of the `v1` tag. Tags are not branches, but a
   tag ruleset that restricts updates to `v*` would stop it (fix: allow GitHub Actions / the bypass actor, then rerun).

## 1. Push the tag

```bash
git tag -a v1.1.0 -m "v1.1.0" <sha-of-the-main-merge-commit>
git push origin v1.1.0
```

Only a full `vX.Y.Z` tag triggers the release workflow; the tag must be on `main` and match `package.json`.

## 2. Check that the release workflow moved `v1`

1. **Actions → Release → the run for `v1.1.0`** is green. Its steps: version check, typecheck, tests, build, `dist/`
   check, **Attest build provenance**, create release, move the major tag.
2. The GitHub release `v1.1.0` exists with generated notes. Edit the notes to paste the 1.1.0 section of `CHANGELOG.md`.
3. `v1` points at the same commit as `v1.1.0`:
   ```bash
   git ls-remote origin refs/tags/v1 refs/tags/v1.1.0 'refs/tags/v1.1.0^{}'
   ```
   `v1` and the peeled `v1.1.0^{}` must show the same SHA. If not, the "Move the major tag" step failed: read its log;
   as a last resort `git tag -f v1 v1.1.0 && git push -f origin refs/tags/v1`.
4. The attestation exists and verifies (also the README instructions):  
   ```bash
   git clone --depth 1 --branch v1.1.0 https://github.com/animark-org/github-action.git /tmp/ga-verify
   gh attestation verify /tmp/ga-verify/dist/index.js --repo animark-org/github-action
   ```
   It must report a verified build from `.github/workflows/release.yml` at `refs/tags/v1.1.0`. It is also listed under
   the repository's **Actions → Attestations** page.

## 3. Marketplace (first listing: the action is not listed yet, see ALIGN_AUDIT §5)

The Marketplace box exists only in the web release form; `gh release create` and the API cannot set it. So:

1. The organization owner accepts the **GitHub Marketplace Developer Agreement** (shown in the release form the first
   time).
2. Decide the name first: the slug derives from `name` in `action.yml` ("Animark Architecture Diff & Lint" gives
   `animark-architecture-diff-lint`; the `&` is dropped). Changing the name later changes the slug.
3. The release `v1.1.0` already exists (step 2), so open it → **Edit** → tick **Publish this Action to the GitHub
   Marketplace**. Pick the primary category (Continuous integration) and a secondary one (Code quality), fix any message
   the form shows about `action.yml` (name unique, icon and colour valid), then **Update release**.
4. Open `https://github.com/marketplace/actions/animark-architecture-diff-lint` and check the title, README and the
   "Use latest version" snippet (`animark-org/github-action@v1`).
5. **Later releases**: tick the same box in each new release's form (for a tag-triggered release, edit the release after the
   workflow created it). The listing follows the latest release; `v1` keeps moving by itself.

## 4. After publishing: check `@v1` in a test repository

Use a throw-away public repository with two `.animark` files. Do this from a **branch and pull request**, not `main`.

- [ ] `.github/workflows/animark.yml` is the README's example, using `animark-org/github-action@v1` (not a SHA).
- [ ] The repository secret `ANIMARK_API_KEY` is set (an `amk_` key), and the workflow passes it as `api_key`.
- [ ] PR 1, one diagram modified, one added: the job finishes green, one sticky comment with a Visual Diagram Diff, the
      annotations on **Files changed**, and `unchecked_count` is `0` in the outputs / log.
- [ ] `style: true` shows `info` findings (blue, as notices), and **does not** make the job fail even with `fail_on: warning`.
- [ ] Push a second commit to the PR: the same comment is updated (no second comment).
- [ ] A diagram with a syntax error: the job fails with an error annotation on the right line; `gate_passed` is `false`.
- [ ] Remove the secret (or use a wrong key), rerun: the failure message says the key is missing or invalid
      (`invalid_api_key`: check or generate a new key). Restore the secret.
- [ ] Optional: temporarily remove `api_key` and rerun many times to see the per-IP rate-limit message pointing to
      `ANIMARK_API_KEY` (only if the limit is actually reached).
- [ ] A fork PR (from another account): the job summary has the report, no comment, no crash.
- [ ] The run log shows the action ran `dist/index.js` of the `v1.1.0` commit; verify with
      `gh attestation verify` on that commit's `dist/index.js`.
- [ ] Defaults: with only `files`/`fail_on` set (as in a 1.0.x workflow) the behaviour is the old one: no style findings,
      no `tools/list` request.

If anything fails: do not delete the tag. Fix forward with `v1.1.1` (the workflow moves `v1`). If `v1.1.0` is
actively harmful, move `v1` back to `v1.0.1` (`git tag -f v1 v1.0.1 && git push -f origin refs/tags/v1`) and fix forward.

## 5. After the release

- Send the `docs/animark-web-16c-suggestions.md` list into the animark-web clean-up pull request.
- Enable Dependabot for `github-actions` so that the pinned SHAs in the workflows get update pull requests (a
  `.github/dependabot.yml` is not part of this batch).
