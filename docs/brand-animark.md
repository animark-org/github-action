# Brand spelling: Animark

Outward-facing text is written **Animark**. Batch 21a replaced every `AniMark` (39 lines in 16 files, plus the rebuilt `dist/index.js`).

## Classification of the former `git grep 'AniMark'` hits

| Class | Where | Action |
| --- | --- | --- |
| A, outward text | README, `action.yml` input descriptions, `package.json` description, report title (`src/comment.ts`), annotations / error messages (`src/main.ts`, `src/linter.ts`, `src/index.ts`, `src/mcp-client.ts`), code comments, tests asserting the text, historical docs quoting those messages | changed |
| A, workflow example | README `name: AniMark` in the sample workflow | changed |
| B, not touched | env var `ANIMARK_API_KEY`, key prefix `amk_`, package name `@animark-org/github-action`, `animark-runner`, User-Agent `animark-github-action`, URLs, trademark wording in `LICENSE` | not part of the `AniMark` spelling, left as is |
| C, matched by the program | `COMMENT_MARKER` = `<!-- animark-pr-diagram-diff -->` | see below |

## C class: how the Action finds its earlier PR comment

`publishComment` (`src/comment.ts`) finds the comment only by the hidden HTML comment `COMMENT_MARKER`
(`body.startsWith(marker)`), then checks the author is a bot or the token's user. It does **not** read the visible
title `## AniMark architecture diff`, and the marker is lowercase and unchanged. So the title change has no
behavioural effect: an old comment titled `AniMark architecture diff` is updated in place and gets the new title.
Test: `__tests__/report.spec.ts`, "updates a comment that carries the old AniMark title, without creating a second one".

`action.yml` `name` was already `Animark Architecture Diff & Lint`, so the Marketplace listing is unaffected.

## Remaining `AniMark` after this change

Only the one test fixture above, which deliberately contains the old title. Nothing else.

## Images containing the word

None: the repository tracks no image files.
