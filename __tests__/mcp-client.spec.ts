import { describe, expect, it, vi } from "vitest";
import { annotate, info } from "../src/actions-io";
import { McpClient, MAX_DSL_CHARS } from "../src/mcp-client";
import { run } from "../src/main";
import { defaultTool, harness, json, noSleep, rpcReply } from "./helpers";

const client = (fetchImpl: unknown, sleep = noSleep, apiKey?: string) =>
  new McpClient({ apiUrl: "https://example.test/api/mcp", fetch: fetchImpl as typeof fetch, sleep, ...(apiKey ? { apiKey } : {}) });
const ok = async (_url: string, init?: RequestInit) => rpcReply(init, defaultTool);
const timeout = async () => {
  throw new DOMException("timed out", "TimeoutError");
};

describe("McpClient", () => {
  it("sends the bearer token and refuses redirects", async () => {
    const fetchImpl = vi.fn(ok);
    await client(fetchImpl, noSleep, "key").validate("flowchart");
    const init = fetchImpl.mock.calls[0]?.[1];
    expect(init?.redirect).toBe("error");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer key");
  });

  it("waits for Retry-After on 429 and then succeeds", async () => {
    const sleep = vi.fn(noSleep);
    const fetchImpl = vi.fn(ok).mockImplementationOnce(async () => json({}, 429, { "Retry-After": "12" }));
    await expect(client(fetchImpl, sleep).validate("flowchart")).resolves.toMatchObject({ valid: true });
    expect(sleep).toHaveBeenCalledWith(12_000);
  });

  it("backs off exponentially, reports a timeout, then stops retrying", async () => {
    const sleep = vi.fn(noSleep);
    const fetchImpl = vi.fn(timeout);
    const c = client(fetchImpl, sleep);
    await expect(c.validate("flowchart")).rejects.toMatchObject({ kind: "timeout", message: expect.stringContaining("did not answer") });
    expect(sleep.mock.calls.map((call) => (call as unknown[])[0])).toEqual([1000, 2000, 4000]);
    await expect(c.validate("flowchart")).rejects.toMatchObject({ kind: "timeout" });
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });

  it("does not retry auth failures and never sends an oversized diagram", async () => {
    const fetchImpl = vi.fn(async () => json({}, 401));
    await expect(client(fetchImpl).validate("flowchart")).rejects.toMatchObject({ kind: "auth" });
    await expect(client(fetchImpl).validate("x".repeat(MAX_DSL_CHARS + 1))).rejects.toMatchObject({ kind: "too-large" });
    await expect(client(fetchImpl).validate("图".repeat(90_000))).rejects.toMatchObject({ kind: "too-large" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("explains SSO_REQUIRED on 403 and keeps the api_key hint for other 403s", async () => {
    const validate = (body: unknown) => client(async () => json(body, 403)).validate("flowchart");
    await expect(validate({ code: "SSO_REQUIRED" })).rejects.toMatchObject({ kind: "auth", message: expect.stringContaining("Organization enforces SSO") });
    await expect(validate({ code: "FORBIDDEN" })).rejects.toMatchObject({ kind: "auth", message: expect.stringContaining("ANIMARK_API_KEY") });
  });

  it("explains the 429 and 401 codes of the public endpoint", async () => {
    const reply = (status: number, body: unknown) => vi.fn(async () => json(body, status, { "Retry-After": "1" }));
    // anonymous: retried, then points at ANIMARK_API_KEY
    const anon = reply(429, { code: "ANONYMOUS_RATE_LIMITED" });
    await expect(client(anon).validate("flowchart")).rejects.toMatchObject({ kind: "rate-limit", message: expect.stringContaining("ANIMARK_API_KEY") });
    expect(anon).toHaveBeenCalledTimes(4);
    // quota used up: not retried, names the plan and the upgrade link from the body
    const quota = reply(429, { code: "KEY_QUOTA_EXHAUSTED", plan: "Pro", upgradeUrl: "https://www.animark.org/upgrade?x=1" });
    await expect(client(quota).validate("flowchart")).rejects.toMatchObject({
      kind: "plan",
      message: expect.stringMatching(/Pro plan.*https:\/\/www\.animark\.org\/upgrade\?x=1/),
    });
    expect(quota).toHaveBeenCalledTimes(1);
    // code inside a JSON-RPC error; hostile upgradeUrl / plan are not echoed
    const nested = reply(429, { error: { code: -32000, data: { code: "KEY_QUOTA_EXHAUSTED", plan: "x`](evil)", upgradeUrl: "javascript:alert(1)" } } });
    const err = await client(nested).validate("flowchart").catch((e: Error) => e);
    expect((err as Error).message).toContain("https://www.animark.org/pricing");
    expect((err as Error).message).not.toMatch(/evil|javascript/);
    // invalid key
    const bad = reply(401, { code: "INVALID_API_KEY" });
    await expect(client(bad).validate("flowchart")).rejects.toMatchObject({ kind: "auth", message: expect.stringMatching(/ANIMARK_API_KEY.*generate a new key/) });
    expect(bad).toHaveBeenCalledTimes(1);
    // no readable code: the generic hint stays
    await expect(client(reply(429, "slow down")).validate("flowchart")).rejects.toMatchObject({ message: expect.stringContaining("Change fewer diagrams per pull request") });
    await expect(client(reply(401, {})).validate("flowchart")).rejects.toMatchObject({ kind: "auth", message: expect.stringContaining("HTTP 401") });
  });

  it("maps 402 and plan codes to a pricing hint without retrying", async () => {
    const fetchImpl = vi.fn(async () => json({}, 402));
    await expect(client(fetchImpl).validate("flowchart")).rejects.toMatchObject({ kind: "plan", message: expect.stringContaining("https://www.animark.org/pricing") });
    for (const [status, code] of [[429, "FREE_PROJECT_LIMIT_REACHED"], [403, "TEAM_SUBSCRIPTION_REQUIRED"]] as const) {
      const f = vi.fn(async () => json({ code }, status));
      await expect(client(f).validate("flowchart")).rejects.toMatchObject({ kind: "plan", message: expect.stringContaining("pricing") });
      expect(f).toHaveBeenCalledTimes(1);
    }
  });

  it("redacts keys and bearer tokens from annotations, summaries and info lines", () => {
    const lines: string[] = [];
    const io = { env: {}, write: (l: string) => lines.push(l) };
    annotate(io, "error", "failed with amk_live_abcdef123456 and Bearer abcdef1234567890");
    info(io, "key amk_live_abcdef123456");
    expect(lines.join("\n")).not.toMatch(/abcdef/);
    expect(lines[0]).toContain("Bearer ***");
  });

  it("requires https", () => {
    expect(() => new McpClient({ apiUrl: "http://example.com/api/mcp", fetch, sleep: noSleep })).toThrow(/https/);
  });
});

describe("degradation", () => {
  const files = [{ filename: "d.animark", status: "added" }];
  const contents = { "head:d.animark": "flowchart" };

  it.each([
    ["timeout", timeout, "did not answer"],
    ["429", async () => json({}, 429, { "Retry-After": "1" }), "Rate limited"],
  ])("explains a %s, still comments, and fails the gate closed", async (_name, mcp, message) => {
    const h = harness({ files, contents, comments: [], mcp });
    expect(await run({ io: h.io, fetch: h.fetch, sleep: noSleep })).toBe(1);
    expect(h.io.lines.join("\n")).toContain("[ANIMARK_UNCHECKED]");
    expect(h.posted[0]?.body).toContain(message);
    expect(h.outputs()).toMatchObject({ error_count: "0", gate_passed: "false" });
  });

  it("passes with a warning when fail_on is none", async () => {
    const h = harness({ files, contents, comments: [], mcp: timeout }, { INPUT_FAIL_ON: "none" });
    expect(await run({ io: h.io, fetch: h.fetch, sleep: noSleep })).toBe(0);
  });
});
