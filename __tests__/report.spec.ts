import { describe, expect, it } from "vitest";
import { buildReport, COMMENT_BUDGET, COMMENT_MARKER, publishComment, type FileReport } from "../src/comment";
import { diffDsl } from "../src/dsl-diff";
import type { ChangeStatus } from "../src/git-diff";
import type { IssueComment } from "../src/github";
import { evaluateGate, type Diagnostic } from "../src/linter";
import { run } from "../src/main";
import { harness, noSleep } from "./helpers";

function file(status: ChangeStatus, extra: { name?: string; before?: string; after?: string; diagnostics?: Diagnostic[] } = {}): FileReport {
  const before = status === "added" ? "" : (extra.before ?? "flowchart\na -> b\n");
  const after = status === "deleted" ? "" : (extra.after ?? "flowchart\na -> c\n");
  const render = { valid: true, studioUrl: "https://www.animark.org/studio?dsl=z.abc", width: 10, height: 10 };
  return {
    change: { path: extra.name ?? `docs/${status}.animark`, status, before, after },
    check: { diagramType: "flowchart", diagnostics: extra.diagnostics ?? [], suppressedCount: 0 },
    before: status === "added" ? {} : { render },
    after: status === "deleted" ? {} : { render },
  };
}

const report = (files: FileReport[], budget?: number): string => buildReport({ files, gate: evaluateGate(files.map((f) => f.check), "error") }, budget);

describe("diff report", () => {
  it("renders an added file with no before side", () => {
    const md = report([file("added")]);
    expect(md.startsWith(COMMENT_MARKER)).toBe(true);
    expect(md).toContain("**Added** · flowchart");
    expect(md).toContain("| _New file_ | [Open animated preview](https://www.animark.org/studio?dsl=z.abc) (10×10) |");
    expect(md).toContain("+a -> c");
  });

  it("renders a modified file with both sides and the source diff", () => {
    const md = report([file("modified")]);
    expect(md).toContain("**Modified**");
    expect(md).toContain("<details><summary>Visual Diagram Diff</summary>");
    expect(md).toContain("-a -> b\n+a -> c");
    expect(md.match(/Open animated preview/g)).toHaveLength(2);
    expect(md).not.toContain("<svg");
  });

  it("renders a deleted file with no after side", () => {
    const md = report([file("deleted")]);
    expect(md).toContain("**Deleted**");
    expect(md).toContain("| _Deleted_ |");
    expect(md).toContain("-a -> b");
  });

  it("neutralises markup and mentions coming from the pull request", () => {
    const md = report([file("modified", { diagnostics: [{ ruleId: "R", severity: "error", line: 1, message: "@octo <img src=x> a|b [x](http://e)" }] })]);
    expect(md).toContain("@​octo &lt;img src=x&gt; a\\|b \\[x\\](http://e)");
    expect(md).toContain("Blocked");
  });

  it("uses a fence longer than any backtick run in the diagram", () => {
    expect(report([file("modified", { after: "flowchart\n```\n" })])).toContain("````diff");
  });
});

describe("comment size budget", () => {
  const big = Array.from({ length: 2500 }, (_, i) => `node n${i} : Service number ${i}`).join("\n");
  const diagnostics: Diagnostic[] = [{ ruleId: "ARCH_CYCLIC_DEPENDENCY", severity: "error", line: 4, message: "cycle", remediation: "break it" }];
  const files = [file("added", { name: "big.animark", after: big, diagnostics }), file("modified", { name: "small.animark" })];

  it("replaces only the oversized preview with a structural summary and keeps every diagnostic", () => {
    expect(report(files, Number.MAX_SAFE_INTEGER).length).toBeGreaterThan(COMMENT_BUDGET);
    const md = report(files);
    expect(md.length).toBeLessThanOrEqual(COMMENT_BUDGET);
    expect(md).toContain("ARCH_CYCLIC_DEPENDENCY");
    expect(md).toContain("_Structural changes:_ +2500 / −0 lines");
    expect(md).toContain("-a -> b"); // the small file keeps its full block
  });

  it("never exceeds the budget even when diagnostics alone are too large", () => {
    const many = Array.from({ length: 800 }, (_, i): Diagnostic => ({ ruleId: "R", severity: "error", line: i + 1, message: "x".repeat(200) }));
    const md = report([file("modified", { diagnostics: many }), file("added", { diagnostics: many })]);
    expect(md.length).toBeLessThanOrEqual(COMMENT_BUDGET);
    expect(md).toContain("more diagnostics omitted");
  });
});

describe("sticky comment", () => {
  function fakeGitHub(comments: IssueComment[], viewer?: string) {
    const calls: string[] = [];
    return {
      calls,
      listComments: async () => comments,
      createComment: async () => void calls.push("create"),
      updateComment: async (id: number) => void calls.push(`update ${id}`),
      getViewerLogin: async () => viewer,
    };
  }
  const always = { mode: "always", hasChanges: true } as const;
  const bot = { login: "github-actions[bot]", type: "Bot" };

  it("creates the comment when no marker exists", async () => {
    const gh = fakeGitHub([{ id: 1, body: "LGTM", user: bot }]);
    expect(await publishComment(gh, 7, "body", always)).toBe("created");
    expect(gh.calls).toEqual(["create"]);
  });

  it("updates the marked comment", async () => {
    const gh = fakeGitHub([{ id: 42, body: `${COMMENT_MARKER}\nold`, user: bot }]);
    expect(await publishComment(gh, 7, "body", always)).toBe("updated");
    expect(gh.calls).toEqual(["update 42"]);
  });

  it("updates a comment that carries the old AniMark title, without creating a second one", async () => {
    const gh = fakeGitHub([{ id: 77, body: `${COMMENT_MARKER}\n## AniMark architecture diff\nold`, user: bot }]);
    expect(await publishComment(gh, 7, "body", always)).toBe("updated");
    expect(gh.calls).toEqual(["update 77"]);
  });

  it("leaves a person's copy of the marker alone", async () => {
    const gh = fakeGitHub([{ id: 5, body: `${COMMENT_MARKER}\nfake`, user: { login: "mallory", type: "User" } }]);
    expect(await publishComment(gh, 7, "body", always)).toBe("created");
  });

  it("honours changes_only and off, but refreshes a stale report", async () => {
    const quiet = { mode: "changes_only", hasChanges: false } as const;
    expect(await publishComment(fakeGitHub([]), 7, "b", quiet)).toBe("skipped");
    expect(await publishComment(fakeGitHub([{ id: 2, body: COMMENT_MARKER, user: bot }]), 7, "b", quiet)).toBe("updated");
    expect(await publishComment(fakeGitHub([]), 7, "b", { mode: "off", hasChanges: true })).toBe("skipped");
  });
});

describe("dsl diff", () => {
  it("counts lines and connections", () => {
    expect(diffDsl("flowchart\na -> b\nb -> c\n", "flowchart\na -> b\nnode d\n")).toMatchObject({ added: 1, removed: 1, connectionsAdded: 0, connectionsRemoved: 1 });
  });
});

describe("end to end", () => {
  it("reports added, modified, deleted and renamed diagrams and ignores other files", async () => {
    const h = harness({
      files: [
        { filename: "a/new.animark", status: "added" },
        { filename: "mod.amk", status: "modified" },
        { filename: "gone.animark", status: "removed" },
        { filename: "moved.animark", status: "renamed", previous_filename: "old name.animark" },
        { filename: "README.md", status: "modified" },
      ],
      contents: {
        "head:a/new.animark": "flowchart\nx -> y\n",
        "merge:mod.amk": "flowchart\na -> b\n",
        "head:mod.amk": "flowchart\na -> c\n",
        "merge:gone.animark": "flowchart\ng -> h\n",
        "merge:old name.animark": "flowchart\nm -> n\n",
        "head:moved.animark": "flowchart\nm -> n\n",
      },
      comments: [],
    });
    expect(await run({ io: h.io, fetch: h.fetch, sleep: noSleep })).toBe(0);
    expect(h.outputs()).toMatchObject({ changed_diagrams_count: "4", error_count: "0", warning_count: "0", gate_passed: "true" });
    expect(h.outputs().preview_dir).toContain("animark-previews");
    expect(h.posted).toHaveLength(1);
    const body = h.posted[0]?.body ?? "";
    for (const s of ["**Added**", "**Modified**", "**Deleted**", "**Renamed**"]) expect(body).toContain(s);
    expect(body).not.toContain("README.md");
    expect(h.summary()).toContain("Animark architecture diff");
    expect(h.toolCalls.filter((c) => c.tool === "validate_dsl")).toHaveLength(3); // deleted files are not linted
  });
});
