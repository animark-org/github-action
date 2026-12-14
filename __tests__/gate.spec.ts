import { describe, expect, it } from "vitest";
import { annotate } from "../src/actions-io";
import { createFileMatcher } from "../src/glob";
import { readInputs } from "../src/inputs";
import { evaluateGate, type CheckResult } from "../src/linter";
import { run } from "../src/main";
import { fakeIo, harness, noSleep, type World } from "./helpers";

const check = (...severities: ("error" | "warning" | "info")[]): CheckResult => ({
  diagnostics: severities.map((severity) => ({ ruleId: "R", severity, message: "m" })),
  suppressedCount: 0,
});

const world = (dsl: string): World => ({ files: [{ filename: "d.animark", status: "added" }], contents: { "head:d.animark": dsl }, comments: [] });

describe("annotations", () => {
  it("formats ::error and ::warning with file and line", async () => {
    const h = harness(world("flowchart warn"));
    await run({ io: h.io, fetch: h.fetch, sleep: noSleep });
    expect(h.io.lines).toContain("::warning file=d.animark,line=3::[ARCH_ORPHAN_INFRA_NODE] orphan node");
    const bad = harness(world("flowchart bad"));
    await run({ io: bad.io, fetch: bad.fetch, sleep: noSleep });
    expect(bad.io.lines).toContain("::error file=d.animark,line=2::[PARSE] cannot parse");
    expect(bad.toolCalls.map((c) => c.tool)).toEqual(["validate_dsl"]);
  });

  it("escapes workflow command injection", () => {
    const io = fakeIo();
    annotate(io, "error", "a\n::set-env name=X::1 50%", { file: "x,y:z.animark", line: 2 });
    expect(io.lines).toEqual(["::error file=x%2Cy%3Az.animark,line=2::a%0A::set-env name=X::1 50%25"]);
  });
});

describe("fail_on", () => {
  it("error blocks on errors only", () => {
    expect(evaluateGate([check("warning", "info")], "error")).toMatchObject({ gatePassed: true, warningCount: 1, errorCount: 0 });
    expect(evaluateGate([check("error")], "error").gatePassed).toBe(false);
  });

  it("warning blocks on warnings", () => {
    expect(evaluateGate([check("warning")], "warning").gatePassed).toBe(false);
    expect(evaluateGate([check("info")], "warning").gatePassed).toBe(true);
  });

  it("none never blocks", () => {
    expect(evaluateGate([check("error", "warning")], "none", true).gatePassed).toBe(true);
  });

  it.each([
    ["error", "flowchart warn", 0, "true"],
    ["warning", "flowchart warn", 1, "false"],
    ["error", "flowchart bad", 1, "false"],
    ["none", "flowchart bad", 0, "true"],
  ])("fail_on=%s with %j exits %i", async (failOn, dsl, exit, passed) => {
    const h = harness(world(dsl), { INPUT_FAIL_ON: failOn });
    expect(await run({ io: h.io, fetch: h.fetch, sleep: noSleep })).toBe(exit);
    expect(h.outputs().gate_passed).toBe(passed);
  });

  it("rejects a misspelled value instead of weakening the gate", () => {
    expect(() => readInputs(fakeIo({ INPUT_FAIL_ON: "eror" }))).toThrow(/fail_on/);
  });

  it("fails closed when a revision cannot be downloaded", async () => {
    const h = harness({ files: [{ filename: "d.animark", status: "added" }], contents: {}, comments: [] });
    expect(await run({ io: h.io, fetch: h.fetch, sleep: noSleep })).toBe(1);
    expect(h.toolCalls).toHaveLength(0);
  });

  it("keeps the gate result when the token cannot comment", async () => {
    const h = harness({ ...world("flowchart"), commentStatus: 403 });
    expect(await run({ io: h.io, fetch: h.fetch, sleep: noSleep })).toBe(0);
    expect(h.io.lines.join("\n")).toContain("pull-requests: write");
  });

  it("does nothing outside pull request events", async () => {
    const h = harness(world("flowchart bad"), { GITHUB_EVENT_NAME: "push" });
    expect(await run({ io: h.io, fetch: h.fetch, sleep: noSleep })).toBe(0);
    expect(h.posted).toHaveLength(0);
  });
});

describe("files glob", () => {
  it("matches the default, braces and exclusions", () => {
    const def = createFileMatcher("**/*.animark,**/*.amk");
    expect(["a.animark", "x/y/b.amk"].every(def)).toBe(true);
    expect(def("a.animark.md")).toBe(false);
    const custom = createFileMatcher("docs/**/*.{animark,amk}\n!docs/drafts/**");
    expect(custom("docs/a.amk")).toBe(true);
    expect(custom("docs/drafts/a.amk")).toBe(false);
    expect(custom("src/a.amk")).toBe(false);
  });
});
