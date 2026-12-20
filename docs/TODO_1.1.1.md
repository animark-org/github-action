# Open items after the v1.1.0 verification (candidates for v1.1.1)

Found while running RELEASE.md §4 against `animark-org/action-v1-test` with `animark-org/github-action@v1`
(`v1.1.0`, commit `906f63a`). Nothing here blocks the release: the gate, the sticky comment, the defaults and the
provenance all behaved as documented.

## 1. Annotation line falls back to line 1 when the server sends no line

**Observed** (test repo PR 2): `docs/broken.animark` has the faulty edge `a ->` on line 5. The job failed correctly
(`gate_passed=false`), but the error annotation was placed on line 1:

```
failure docs/broken.animark:1 [ORPHAN_EDGE] Orphan edges removed: edge a-> (missing to='')
```

The server diagnostic carried no `line`. A second faulty line (`b ??? a`, line 6) was not reported at all.

**Cause**: `src/linter.ts:137`, `line: d.line ?? 1`. `src/mcp-client.ts:167` only copies `line` when the server sends a
number, so a diagnostic without one is shown on line 1. RELEASE.md §4 expects "an error annotation on the right line".

**Where the fix belongs**: the missing line comes from the server (`validate_dsl`), so the real fix is there. In this
repository the options are:

- [ ] Server side (animark-web): return `line` for `ORPHAN_EDGE` and similar rules. Then no change is needed here.
- [ ] Action side, optional: when `line` is missing and the message quotes a source fragment (here `a->`), look the
      fragment up in the file and use that line; otherwise keep 1. Decide whether a guess is acceptable. A wrong line
      is worse than line 1.
- [ ] Document the fallback in the README ("annotations without a server line are shown on line 1") so it is not read
      as a bug.
- [ ] Add a test in `__tests__/` for a diagnostic without `line`, pinning the chosen behaviour.
- [ ] Separately, report to the server team: `b ??? a` is accepted silently.

**Done when**: the broken-diagram case in the test repo puts the annotation on line 5, or the README says why it
cannot, and a test covers the choice.

## 2. `style: true` info findings were not seen in a real run

**Observed** (test repo PR 1): with `style: true` and `fail_on: warning`, the run was green with `info_count=0` and
`unchecked_count=0`. `unchecked_count=0` shows the backend accepted the style request (otherwise the run would report
`style-unsupported`), so the style rules ran and found nothing in the diagrams used. The sloppy test diagram (no title,
one very long label, one node without edges) triggered nothing.

**Not verified yet**:

- an `info` finding appears in the PR comment (with its *Suggested fix* and rule link),
- the annotation shows as a blue notice on **Files changed**,
- the job stays green with `fail_on: warning` while an `info` finding is present.

The behaviour is covered by unit tests (`__tests__/features.spec.ts`, `info` never counts in `src/linter.ts`), but not
yet seen end to end.

**To do**:

- [ ] Get the list of style rules from the AniMark MCP 2.1.0 docs (the README does not list them), and pick a rule that
      is easy to trigger.
- [ ] Add a diagram that triggers it to a PR in `animark-org/action-v1-test`, with `style: true` and
      `fail_on: warning` (the setup of PR 1 there).
- [ ] Check the three points above and record the result (a short note in this file is enough).
- [ ] If the rules cannot be triggered with `flowchart`, try another diagram type before concluding anything.

**Done when**: one real `info` finding was seen as a notice, in the comment, with a green job; or the style rules are
confirmed to be inactive on the public endpoint and that is reported to the server team.

## Other checks of RELEASE.md §4 still open

Need a person, not covered by the two items above:

- [ ] Wrong or missing `ANIMARK_API_KEY` (message mentions `invalid_api_key`).
- [ ] Fork PR from another account: job summary only, no comment, no crash.
- [ ] Optional: per-IP rate-limit message without `api_key`.

## Test repository

`animark-org/action-v1-test` (public) holds open PRs 1, 2 and 3 and the secret `ANIMARK_API_KEY`. Close the PRs and
delete the repository (or at least the secret) once the open checks are done.
