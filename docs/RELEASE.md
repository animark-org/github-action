# Releasing (checklist for the maintainer)

Everything below is done by a person with admin rights on `animark-org/github-action`. `<版本>` stands for the full
version without the `v` (for example `1.2.3`); the tag is `v<版本>`.

## What is automatic and what is not

- **Automatic:** pushing a full `vX.Y.Z` tag starts `.github/workflows/release.yml`. It checks the tag against
  `package.json` and `main`, runs typecheck, tests, build and the `dist/` check, attests the build provenance of
  `dist/index.js`, **creates the GitHub Release** (with generated notes) and **moves the floating major tag** (`v1`, ...)
  to the same commit, unless a newer `vX.*.*` already exists.
- **Manual:** publishing to the GitHub Marketplace. The box exists only in the web form of a release; `gh release create`
  and the API cannot set it. After the workflow has created the Release, edit it on GitHub and tick it (section 3).
- **Manual:** the preparation pull request before the tag, and the checks after it.

## 0. Before the tag: the preparation pull request

A release starts from a pull request that contains only the version change, merged into `main` with a merge commit:

1. `package.json` and the root entries of `package-lock.json`: `version` set to `<版本>`.
2. `CHANGELOG.md`: the `Unreleased` heading becomes `## <版本> - <date of the tag push>` (content unchanged). If the date
   changes before the tag is pushed, fix it in its own commit and pull request first, then tag that commit.
3. README examples that pin a version are updated to `v<major>` or `v<版本>`.
4. `npm ci && npm run typecheck && npm test && npm run build`; commit `dist/` if the build changed it. CI repeats
   this and fails if `dist/` does not match the sources.
5. Merge it (CI green, state CLEAN), then on the updated `main`:
   ```bash
   git fetch origin && git checkout main && git pull --ff-only
   node -p 'require("./package.json").version'   # must print <版本>
   ```
6. Once per repository, confirm: Actions are enabled; artifact attestations are available (public repository); no tag
   ruleset restricts creating or updating `v*` tags for GitHub Actions (otherwise allow the bypass actor and rerun).

## 1. Push the tag

```bash
git tag -a v<版本> -m "v<版本>" <sha-of-the-main-merge-commit>
git push origin v<版本>
```

Only a full `vX.Y.Z` tag triggers the workflow; the tag must be on `main` and match `package.json`.

## 2. Check the workflow result

1. **Actions → Release → the run for `v<版本>`** is green (version check, typecheck, tests, build, `dist/` check,
   attestation, release, major tag).
2. The GitHub Release `v<版本>` exists. Edit its notes to paste the `<版本>` section of `CHANGELOG.md`.
3. The major tag points at the same commit as the release:
   ```bash
   git ls-remote origin refs/tags/v<major> refs/tags/v<版本> 'refs/tags/v<版本>^{}'
   ```
   `v<major>` and the peeled `v<版本>^{}` must show the same SHA. If not, read the log of "Move the major tag"; as a last
   resort `git tag -f v<major> v<版本> && git push -f origin refs/tags/v<major>`.
4. The attestation verifies (also the README instructions):
   ```bash
   git clone --depth 1 --branch v<版本> https://github.com/animark-org/github-action.git /tmp/ga-verify
   gh attestation verify /tmp/ga-verify/dist/index.js --repo animark-org/github-action
   ```
   It must report a verified build from `.github/workflows/release.yml` at `refs/tags/v<版本>`.

## 3. Marketplace (manual, on the web)

1. Open the Release `v<版本>` on GitHub → **Edit** → tick **Publish this Action to the GitHub Marketplace** → **Update
   release**. This must be done for every release that should appear there; the listing follows the latest one.
2. First listing only: the organization owner accepts the **GitHub Marketplace Developer Agreement** (shown in the form),
   and picks a primary category (Continuous integration) and a secondary one (Code quality). Fix any message the form
   shows about `action.yml` (name unique, icon and colour valid).
3. The slug derives from `name` in `action.yml` (`Animark Architecture Diff & Lint` gives
   `animark-architecture-diff-lint`; the `&` is dropped). Changing the name later changes the slug, so decide it first.
4. Open `https://github.com/marketplace/actions/animark-architecture-diff-lint` and check the title, README and the
   "Use latest version" snippet (`animark-org/github-action@v<major>`).

## 4. Check `@v<major>` in a test repository

Use a throw-away public repository with two `.animark` files, from a **branch and pull request**, not `main`.

- [ ] The workflow is the README's example, using `animark-org/github-action@v<major>` (not a SHA).
- [ ] The secret `ANIMARK_API_KEY` (an `amk_` key) is set and passed as `api_key`.
- [ ] PR 1, one diagram modified and one added: the job is green, one sticky comment with a Visual Diagram Diff,
      annotations on **Files changed**, `unchecked_count` is `0`.
- [ ] `style: true` shows `info` findings and does not fail the job even with `fail_on: warning`.
- [ ] A second commit on the PR updates the same comment (no second comment).
- [ ] A diagram with a syntax error fails the job with an error annotation on the right line; `gate_passed` is `false`.
- [ ] A missing or wrong key fails with the invalid-key message (`invalid_api_key`). Restore the secret afterwards.
- [ ] A fork PR: the job summary has the report, no comment, no crash.
- [ ] The run used `dist/index.js` of the `v<版本>` commit (`gh attestation verify` on that file).
- [ ] Defaults: with only `files` / `fail_on` set, behaviour matches the previous minor version.

If anything fails: do not delete the tag. Fix forward with the next patch version (the workflow moves the major tag). If
the release is actively harmful, move the major tag back to the previous good full tag
(`git tag -f v<major> v<previous> && git push -f origin refs/tags/v<major>`) and fix forward.

## 5. Housekeeping

- Keep Dependabot enabled for `github-actions` so that the pinned SHAs in the workflows get update pull requests.
