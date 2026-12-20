// Batch 16b: style, severities, locale, on_service_error, rate limits and annotation limits.
import { describe, expect, it } from "vitest";
import { readInputs } from "../src/inputs";
import { evaluateGate, isLintable, planAnnotations, type CheckResult, type PlannedAnnotation } from "../src/linter";
import { run } from "../src/main";
import { defaultTool, fakeIo, harness, json, noSleep, type Harness, type World } from "./helpers";

const timeout = async () => {
  throw new DOMException("timed out", "TimeoutError");
};

const world = (files: Record<string, { status?: string; before?: string; after: string; previous?: string }>, extra: Partial<World> = {}): World => ({
  files: Object.entries(files).map(([filename, f]) => ({ filename, status: f.status ?? "added", ...(f.previous ? { previous_filename: f.previous } : {}) })),
  contents: Object.fromEntries(Object.entries(files).flatMap(([n, f]) => [[`head:${n}`, f.after], ...(f.before === undefined ? [] : [[`merge:${f.previous ?? n}`, f.before]])])),
  comments: [],
  ...extra,
});
const one = (dsl: string, status = "added", extra: Partial<World> = {}, before = "flowchart\n"): World => world({ "d.animark": { status, before, after: dsl } }, extra);
const go = async (h: Harness): Promise<number> => run({ io: h.io, fetch: h.fetch, sleep: noSleep });
const lines = (h: Harness, prefix: string): string[] => h.io.lines.filter((l) => l.startsWith(prefix));

describe("style", () => {
  it("is off by default: no probe and no style argument in any request", async () => {
    const h = harness(one("flowchart colorful", "modified"));
    expect(await go(h)).toBe(0);
    expect(h.requests).not.toContain("tools/list");
    expect(h.toolCalls.every((c) => !("style" in c.args))).toBe(true);
    expect(h.posted[0]?.body).not.toContain("no-literal-color");
  });

  it("style: false behaves like unset", () => {
    expect(readInputs(fakeIo({ INPUT_STYLE: "false" })).style).toBe(false);
    expect(readInputs(fakeIo({ INPUT_STYLE: "TRUE" })).style).toBe(true);
    expect(() => readInputs(fakeIo({ INPUT_STYLE: "yes" }))).toThrow(/style/);
  });

  it("sends style: true after probing once for the whole run", async () => {
    const h = harness(world({ "a.animark": { after: "flowchart colorful" }, "b.animark": { after: "flowchart colorful" } }), { INPUT_STYLE: "true" });
    expect(await go(h)).toBe(0);
    expect(h.requests.filter((r) => r === "tools/list")).toHaveLength(1);
    expect(h.toolCalls.filter((c) => c.tool === "validate_dsl").every((c) => c.args.style === true)).toBe(true);
  });

  it("shows style findings as info with fix and docs, and they never fail the gate", async () => {
    const h = harness(one("flowchart colorful"), { INPUT_STYLE: "true", INPUT_FAIL_ON: "warning" });
    expect(await go(h)).toBe(0);
    expect(h.io.lines).toContain("::notice file=d.animark,line=4::[no-literal-color] literal color");
    const body = h.posted[0]?.body ?? "";
    expect(body).toContain("| no-literal-color | 🔵 info | 4 | literal color | use a semantic color [docs](https://www.animark.org/docs/style/no-literal-color) |");
    expect(h.outputs()).toMatchObject({ warning_count: "0", error_count: "0", gate_passed: "true" });
  });

  it("keeps engine warnings as warnings", async () => {
    const h = harness(one("flowchart enginenote"), { INPUT_FAIL_ON: "warning" });
    expect(await go(h)).toBe(1);
    expect(h.outputs().warning_count).toBe("1");
  });

  describe("on a backend older than 2.1.0", () => {
    const legacy = (inputs: Record<string, string> = {}) => harness(one("flowchart colorful", "added", { legacy: true }), { INPUT_STYLE: "true", ...inputs });

    it("does not send style and does not read the empty answer as 'no problems'", async () => {
      const h = legacy();
      expect(await go(h)).toBe(1);
      expect(h.toolCalls.every((c) => !("style" in c.args))).toBe(true);
      const body = h.posted[0]?.body ?? "";
      expect(body).toContain("1 diagram(s) were not checked");
      expect(body).toContain("MCP 2.1.0");
      expect(body).not.toContain("No problems found");
      expect(h.outputs()).toMatchObject({ unchecked_count: "1", gate_passed: "false" });
      expect(h.io.lines.join("\n")).toContain("[ANIMARK_UNCHECKED]");
    });

    it("still runs the other checks and previews", async () => {
      const h = legacy();
      await go(h);
      expect(h.requests).toEqual(["tools/list", "tools/call:validate_dsl", "tools/call:lint_architecture", "tools/call:render_diagram"]);
    });

    it("passes with on_service_error: pass, but says so", async () => {
      const h = legacy({ INPUT_ON_SERVICE_ERROR: "pass" });
      expect(await go(h)).toBe(0);
      expect(h.posted[0]?.body).toContain("on_service_error: pass");
      expect(h.outputs().unchecked_count).toBe("1");
    });

    it("treats a backend without tools/list as not supporting style", async () => {
      const h = harness(one("flowchart"), {
        INPUT_STYLE: "true",
        INPUT_ON_SERVICE_ERROR: "pass",
      });
      const real = h.fetch;
      const seen: string[] = [];
      const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
        const body = init?.body ? (JSON.parse(String(init.body)) as { id: number; method?: string }) : undefined;
        if (body?.method === "tools/list") {
          seen.push("list");
          return json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
        }
        return real(input, init);
      }) as typeof fetch;
      expect(await run({ io: h.io, fetch: fetchImpl, sleep: noSleep })).toBe(0);
      expect(seen).toHaveLength(1);
      expect(h.outputs().unchecked_count).toBe("1");
    });
  });
});

describe("severity", () => {
  const check = (...severities: ("error" | "warning" | "info")[]): CheckResult => ({ diagnostics: severities.map((severity) => ({ ruleId: "R", severity, message: "m" })), suppressedCount: 0 });

  it("info_count counts info diagnostics only, and the output is set", async () => {
    expect(evaluateGate([check("info", "info", "warning", "error")], "none")).toMatchObject({ infoCount: 2, warningCount: 1, errorCount: 1 });
    const h = harness(world({ "a.animark": { after: "flowchart colorful" }, "b.animark": { after: "flowchart colorful" }, "c.animark": { after: "flowchart" } }), { INPUT_STYLE: "true" });
    await go(h);
    expect(h.outputs()).toMatchObject({ info_count: "2", warning_count: "0" });
    const none = harness(one("flowchart"));
    await go(none);
    expect(none.outputs().info_count).toBe("0");
  });

  it("info never counts towards fail_on, even with warning", () => {
    expect(evaluateGate([check("info", "info", "info")], "warning")).toMatchObject({ gatePassed: true, errorCount: 0, warningCount: 0 });
    expect(evaluateGate([check("info", "warning")], "warning").gatePassed).toBe(false);
  });
});

describe("locale", () => {
  const dsl = "flowchart";
  const renders = (h: Harness) => h.toolCalls.filter((c) => c.tool === "render_diagram");

  it("is validated against the server's values", () => {
    expect(readInputs(fakeIo({ INPUT_LOCALE: "zh-cn" })).locale).toBe("zh-CN");
    expect(readInputs(fakeIo({})).locale).toBeUndefined();
    expect(() => readInputs(fakeIo({ INPUT_LOCALE: "zh-TW" }))).toThrow(/locale/);
  });

  it("is sent to render_diagram when set, and omitted otherwise", async () => {
    const withLocale = harness(one(dsl), { INPUT_LOCALE: "zh-CN" });
    await go(withLocale);
    expect(renders(withLocale).map((c) => c.args.locale)).toEqual(["zh-CN"]);
    expect(withLocale.toolCalls.filter((c) => c.tool !== "render_diagram").every((c) => !("locale" in c.args))).toBe(true);
    const plain = harness(one(dsl));
    await go(plain);
    expect(renders(plain).every((c) => !("locale" in c.args))).toBe(true);
  });

  it("retries once without locale when an older backend rejects it, and remembers", async () => {
    const h = harness(world({ "a.animark": { after: dsl }, "b.animark": { after: dsl } }, { rejectLocale: true }), { INPUT_LOCALE: "zh-CN" });
    expect(await go(h)).toBe(0);
    const r = renders(h);
    // a: rejected + retried, b: sent without locale straight away
    expect(r.map((c) => "locale" in c.args)).toEqual([true, false, false]);
    expect(h.posted[0]?.body).toContain("Open animated preview");
    expect(h.io.lines.join("\n")).toContain("does not support `locale`");
  });
});

describe("on_service_error", () => {
  const files = world({ "d.animark": { after: "flowchart" } });

  it("rejects other values", () => {
    expect(() => readInputs(fakeIo({ INPUT_ON_SERVICE_ERROR: "ignore" }))).toThrow(/on_service_error/);
    expect(readInputs(fakeIo({})).onServiceError).toBe("fail");
  });

  it.each([
    ["timeout", timeout],
    ["429", async () => json({}, 429, { "Retry-After": "1" })],
    ["503", async () => json({}, 503)],
    ["network", async () => Promise.reject(new TypeError("fetch failed"))],
  ])("fail (default): %s fails the gate", async (_n, mcp) => {
    const h = harness({ ...files, mcp });
    expect(await go(h)).toBe(1);
    expect(h.outputs()).toMatchObject({ gate_passed: "false", unchecked_count: "1" });
  });

  it.each([
    ["timeout", timeout],
    ["429", async () => json({}, 429, { "Retry-After": "1" })],
    ["503", async () => json({}, 503)],
  ])("pass: %s does not fail the gate and is prominent everywhere", async (_n, mcp) => {
    const h = harness({ ...files, mcp }, { INPUT_ON_SERVICE_ERROR: "pass" });
    expect(await go(h)).toBe(0);
    expect(h.outputs()).toMatchObject({ gate_passed: "true", unchecked_count: "1" });
    for (const text of [h.posted[0]?.body ?? "", h.summary()]) {
      expect(text).toContain("**1 diagram(s) were not checked.**");
      expect(text).toContain("on_service_error: pass");
      expect(text).toContain("✅ **Passed** (⚠️ 1 not checked)");
    }
    expect(h.io.lines.join("\n")).toContain("[ANIMARK_UNCHECKED]");
  });

  it("pass: an invalid diagram still fails", async () => {
    const h = harness(one("flowchart bad"), { INPUT_ON_SERVICE_ERROR: "pass" });
    expect(await go(h)).toBe(1);
  });

  it("pass: a too large diagram still fails", async () => {
    const h = harness(one(`flowchart\n${"a -> b\n".repeat(20_000)}`), { INPUT_ON_SERVICE_ERROR: "pass" });
    expect(await go(h)).toBe(1);
    expect(h.outputs().error_count).toBe("1");
  });

  it("pass: misconfiguration (401) and a failed download still fail", async () => {
    const auth = harness({ ...files, mcp: async () => json({}, 401) }, { INPUT_ON_SERVICE_ERROR: "pass" });
    expect(await go(auth)).toBe(1);
    const missing = harness({ files: [{ filename: "d.animark", status: "added" }], contents: {}, comments: [] }, { INPUT_ON_SERVICE_ERROR: "pass" });
    expect(await go(missing)).toBe(1);
  });

  it("pass: real findings are still judged by fail_on next to an outage", async () => {
    const h = harness(world({ "a.animark": { after: "flowchart bad" }, "b.animark": { after: "flowchart" } }), { INPUT_ON_SERVICE_ERROR: "pass" });
    expect(await go(h)).toBe(1);
  });

  it("fail_on: none still never blocks", async () => {
    const h = harness({ ...files, mcp: timeout }, { INPUT_FAIL_ON: "none" });
    expect(await go(h)).toBe(0);
  });

  it("gate math", () => {
    const unchecked = (uncheckedKind: CheckResult["uncheckedKind"]): CheckResult => ({ diagnostics: [], suppressedCount: 0, unchecked: "x", ...(uncheckedKind ? { uncheckedKind } : {}) });
    expect(evaluateGate([unchecked("timeout")], "error", false, "pass")).toMatchObject({ gatePassed: true, uncheckedCount: 1, uncheckedIgnored: 1 });
    expect(evaluateGate([unchecked("timeout")], "error", false, "fail")).toMatchObject({ gatePassed: false, uncheckedIgnored: 0 });
    expect(evaluateGate([unchecked(undefined)], "error", false, "pass").gatePassed).toBe(false);
    expect(evaluateGate([unchecked("auth")], "error", false, "pass").gatePassed).toBe(false);
    expect(evaluateGate([unchecked("timeout")], "error", true, "pass").gatePassed).toBe(false);
  });
});

describe("rate limit", () => {
  const limited = (inputs: Record<string, string> = {}) =>
    harness({ ...world({ "d.animark": { after: "flowchart" } }), mcp: async () => json({}, 429, { "Retry-After": "1" }) }, inputs);

  it("explains per-IP limiting and offers workable options, never an api_key quota", async () => {
    const h = limited();
    await go(h);
    const body = h.posted[0]?.body ?? "";
    expect(body).toMatch(/per IP address/);
    expect(body).toMatch(/share IP addresses/);
    for (const option of [/fewer diagrams per pull request/, /on_service_error: pass/, /private animark-runner/]) expect(body).toMatch(option);
    expect(body).not.toMatch(/higher quota|ignores api_key/);
    expect(h.io.lines.join("\n")).not.toMatch(/higher quota/);
  });

  it("puts the same hint in a line at the top of the comment", async () => {
    const h = limited();
    await go(h);
    const body = h.posted[0]?.body ?? "";
    const top = body.slice(0, body.indexOf("### "));
    expect(top).toContain("⏱️ The public AniMark endpoint limits requests per IP address");
  });

  it("a plan quota that stays exhausted is unchecked: it fails the gate, and passes with on_service_error: pass", async () => {
    const quota = async () => json({ code: "plan_quota_exhausted", scope: "key", plan: "free", upgradeUrl: "https://www.animark.org/pricing" }, 429, { "Retry-After": "1" });
    const run1 = async (inputs: Record<string, string>) => {
      const h = harness({ ...world({ "d.animark": { after: "flowchart" } }), mcp: quota }, inputs);
      const code = await go(h);
      return { h, code };
    };
    const failed = await run1({});
    expect(failed.code).toBe(1);
    expect(failed.h.outputs()).toMatchObject({ gate_passed: "false", unchecked_count: "1" });
    expect(failed.h.posted[0]?.body).toMatch(/Free plan.*https:\/\/www\.animark\.org\/pricing/);
    expect(failed.h.posted[0]?.body).not.toContain("per IP address");
    const passed = await run1({ INPUT_ON_SERVICE_ERROR: "pass" });
    expect(passed.code).toBe(0);
    expect(passed.h.outputs()).toMatchObject({ gate_passed: "true", unchecked_count: "1" });
    expect(passed.h.io.lines.join("\n")).toContain("[ANIMARK_UNCHECKED]");
  });

  it("adds no hint without a rate limit", async () => {
    const h = harness(one("flowchart"));
    await go(h);
    expect(h.posted[0]?.body).not.toContain("⏱️");
  });
});

describe("request counts", () => {
  const call = (n: string) => `tools/call:${n}`;
  const [V, L, R] = [call("validate_dsl"), call("lint_architecture"), call("render_diagram")];
  const modified = (dsl: string, extra: Partial<World> = {}): World => one(dsl, "modified", extra, `${dsl} old`);

  it.each([
    ["added", one("flowchart"), {}, [V, L, R]],
    ["modified", modified("flowchart"), {}, [V, L, R, R]],
    ["modified, invalid", modified("flowchart bad"), {}, [V, R]],
    ["deleted", world({ "d.animark": { status: "removed", before: "flowchart", after: "" } }), {}, [R]],
    ["modified, a type lint does not support", modified("sequence"), {}, [V, R, R]],
    ["added, previews: false", one("flowchart"), { INPUT_PREVIEWS: "false" }, [V, L]],
    ["modified, previews: false", modified("flowchart"), { INPUT_PREVIEWS: "false" }, [V, L]],
    ["deleted, previews: false", world({ "d.animark": { status: "removed", before: "flowchart", after: "" } }), { INPUT_PREVIEWS: "false" }, []],
    ["modified, comment_mode: off still renders", modified("flowchart"), { INPUT_COMMENT_MODE: "off" }, [V, L, R, R]],
    ["rename without edits", world({ "d.animark": { status: "renamed", previous: "old.animark", before: "flowchart", after: "flowchart" } }), {}, [V, L, R]],
    ["modified, style on", modified("flowchart"), { INPUT_STYLE: "true" }, ["tools/list", V, L, R, R]],
  ] as [string, World, Record<string, string>, string[]][])("%s", async (_name, w, inputs, expected) => {
    const h = harness(w, inputs);
    await go(h);
    expect(h.requests).toEqual(expected);
  });

  it("probes once however many files there are", async () => {
    const h = harness(world({ "a.animark": { after: "flowchart" }, "b.animark": { after: "flowchart" }, "c.animark": { after: "flowchart" } }), { INPUT_STYLE: "true" });
    await go(h);
    expect(h.requests.filter((r) => r === "tools/list")).toHaveLength(1);
    expect(h.requests).toHaveLength(1 + 3 * 3);
  });

  it("comment_mode: off still renders and writes preview_dir", async () => {
    const h = harness(one("flowchart"), { INPUT_COMMENT_MODE: "off" });
    await go(h);
    expect(h.outputs().preview_dir).not.toBe("");
    expect(h.posted).toHaveLength(0);
  });

  it("previews: false sends no render_diagram request and leaves preview_dir empty", async () => {
    const h = harness(world({ "a.animark": { status: "modified", before: "flowchart", after: "flowchart x" }, "b.animark": { after: "sequence" } }), { INPUT_PREVIEWS: "false" });
    expect(await go(h)).toBe(0);
    expect(h.toolCalls.some((c) => c.tool === "render_diagram")).toBe(false);
    expect(h.outputs().preview_dir).toBe("");
    expect(h.posted[0]?.body).not.toContain("| Before | After |");
    expect(h.posted[0]?.body).toContain("Visual Diagram Diff");
  });

  it("previews defaults to true and validates its value", () => {
    expect(readInputs(fakeIo({})).previews).toBe(true);
    expect(readInputs(fakeIo({ INPUT_PREVIEWS: "false" })).previews).toBe(false);
    expect(() => readInputs(fakeIo({ INPUT_PREVIEWS: "no" }))).toThrow(/previews/);
  });

  it("knows which diagram types lint supports", () => {
    for (const t of ["architecture", "c4", "c4-context", "deployment", "flowchart", "component", undefined]) expect(isLintable(t)).toBe(true);
    for (const t of ["sequence", "er", "state", "sankey"]) expect(isLintable(t)).toBe(false);
  });
});

describe("annotation limits", () => {
  const many = (n: number, severity: string, offset = 0) => Array.from({ length: n }, (_, i) => ({ ruleId: `R${severity}${i + offset}`, severity, line: i + 1, message: `${severity} ${i}` }));
  const noisy = (errors: number, warnings: number, infos: number): World =>
    one("flowchart", "added", {
      tool: (tool, dsl, args) =>
        tool === "lint_architecture"
          ? { supported: true, diagnostics: [...many(errors, "error"), ...many(warnings, "warning"), ...many(infos, "info")], suppressedCount: 0, notices: [] }
          : defaultTool(tool, dsl, args),
    });

  it("stays within GitHub's limits, keeps the verdict, and says how many are only in the report", async () => {
    const h = harness(noisy(12, 12, 12));
    expect(await go(h)).toBe(1);
    expect(lines(h, "::error")).toHaveLength(10); // 9 findings + the gate verdict
    expect(lines(h, "::error").at(-1)).toContain("AniMark gate failed");
    expect(lines(h, "::warning")).toHaveLength(9); // 8 findings + the summary
    expect(lines(h, "::notice")).toHaveLength(10);
    const summary = lines(h, "::warning").at(-1) ?? "";
    expect(summary).toContain("9 more finding(s) not shown as annotations");
    expect(h.summary()).toContain("9 more finding(s) are not shown as annotations");
    expect(h.posted[0]?.body).toContain("9 more finding(s) are not shown as annotations");
    expect(h.posted[0]?.body.match(/\| R(error|warning|info)\d+ /g)).toHaveLength(36);
  });

  it("emits errors before warnings before info, in that order of importance", () => {
    const all: PlannedAnnotation[] = [
      ...Array.from({ length: 15 }, (_, i) => ({ level: "notice" as const, message: `n${i}` })),
      ...Array.from({ length: 15 }, (_, i) => ({ level: "warning" as const, message: `w${i}` })),
      ...Array.from({ length: 15 }, (_, i) => ({ level: "error" as const, message: `e${i}` })),
    ];
    const plan = planAnnotations(all, { error: 1, warning: 1 });
    expect(plan.emit.filter((a) => a.level === "error").map((a) => a.message)).toEqual(Array.from({ length: 9 }, (_, i) => `e${i}`));
    expect(plan.hidden).toBe(6 + 7 + 5);
  });

  it("adds no summary when everything fits", async () => {
    const h = harness(noisy(2, 2, 2));
    await go(h);
    expect(lines(h, "::warning").join("\n")).not.toContain("not shown as annotations");
    expect(h.summary()).not.toContain("not shown as annotations");
  });
});
