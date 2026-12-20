import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ActionsIo, Env } from "../src/actions-io";

export const noSleep = async (): Promise<void> => {};

export function fakeIo(env: Env = {}): ActionsIo & { lines: string[] } {
  const lines: string[] = [];
  return { env, lines, write: (line) => void lines.push(line) };
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

export interface ToolCall {
  tool: string;
  dsl: string;
  args: Record<string, unknown>;
  headers: Record<string, string>;
}

export type ToolHandler = (tool: string, dsl: string, args: Record<string, unknown>) => Record<string, unknown>;

/** A well behaved service: "bad" DSL is invalid, "warn" raises a lint warning. */
export const defaultTool: ToolHandler = (tool, dsl, args) => {
  const bad = dsl.includes("bad");
  const type = dsl.startsWith("sequence") ? "sequence" : "flowchart";
  if (tool === "validate_dsl") {
    // "colorful" breaks a style rule, but only when the caller asked for style checks.
    const style = args.style === true && !bad && dsl.includes("colorful");
    const warnings = [
      ...(dsl.includes("enginenote") ? [{ line: 1, message: "engine warning" }] : []),
      ...(style ? [{ line: 4, code: "no-literal-color", severity: "info", message: "literal color", fix: "use a semantic color", docs: "https://www.animark.org/docs/style/no-literal-color" }] : []),
    ];
    return { valid: !bad, diagramType: type, errors: bad ? [{ line: 2, code: "PARSE", message: "cannot parse" }] : [], ...(warnings.length ? { warnings } : {}) };
  }
  if (tool === "lint_architecture") {
    const diagnostics = dsl.includes("warn")
      ? [{ ruleId: "ARCH_ORPHAN_INFRA_NODE", severity: "warning", line: 3, message: "orphan node", remediation: "connect it" }]
      : [];
    return { supported: true, diagnostics, suppressedCount: 0, notices: [] };
  }
  return { valid: !bad, diagramType: type, svg: "<svg></svg>", width: 100, height: 50, studioUrl: "https://www.animark.org/studio?dsl=z.abc" };
};

export function rpcReply(init: RequestInit | undefined, handler: ToolHandler): Response {
  const req = JSON.parse(String(init?.body)) as { id: number; params: { name: string; arguments: Record<string, unknown> & { dsl: string } } };
  const data = handler(req.params.name, req.params.arguments.dsl, req.params.arguments);
  return json({ jsonrpc: "2.0", id: req.id, result: { structuredContent: data, content: [] } });
}

export interface World {
  files: { filename: string; status: string; previous_filename?: string }[];
  /** "ref:path" → content */
  contents: Record<string, string>;
  comments: { id: number; body: string; user: { login: string; type: string } }[];
  commentStatus?: number;
  tool?: ToolHandler;
  mcp?: (init?: RequestInit) => Promise<Response>;
  /** An AniMark backend older than MCP 2.1.0: `tools/list` has no `style`, and the argument is dropped silently. */
  legacy?: boolean;
  /** A backend whose strict schema refuses `locale` with JSON-RPC -32602. */
  rejectLocale?: boolean;
}

export interface Harness {
  io: ActionsIo & { lines: string[] };
  fetch: typeof fetch;
  posted: { method: string; url: string; body: string }[];
  toolCalls: ToolCall[];
  /** Every JSON-RPC method sent to the service, `tools/call` ones as `tools/call:<tool>`. */
  requests: string[];
  outputs(): Record<string, string>;
  summary(): string;
}

export function harness(world: World, inputs: Env = {}): Harness {
  const dir = mkdtempSync(path.join(tmpdir(), "animark-action-"));
  const event = path.join(dir, "event.json");
  writeFileSync(event, JSON.stringify({ pull_request: { number: 7, base: { sha: "base" }, head: { sha: "head" } } }));
  writeFileSync(path.join(dir, "out"), "");
  writeFileSync(path.join(dir, "summary"), "");
  const io = fakeIo({
    INPUT_GITHUB_TOKEN: "token",
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_EVENT_PATH: event,
    GITHUB_REPOSITORY: "o/r",
    GITHUB_OUTPUT: path.join(dir, "out"),
    GITHUB_STEP_SUMMARY: path.join(dir, "summary"),
    RUNNER_TEMP: dir,
    ...inputs,
  });
  const posted: Harness["posted"] = [];
  const toolCalls: ToolCall[] = [];
  const requests: string[] = [];

  const fakeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    if (url.host !== "api.github.com") {
      if (world.mcp) return world.mcp(init);
      const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: { name: string; arguments: Record<string, unknown> & { dsl: string } } };
      if (body.method === "tools/list") {
        requests.push("tools/list");
        const style = world.legacy ? {} : { style: { type: "boolean" } };
        const tools = [{ name: "validate_dsl", inputSchema: { type: "object", properties: { dsl: { type: "string" }, ...style } } }, { name: "lint_architecture", inputSchema: {} }];
        return json({ jsonrpc: "2.0", id: body.id, result: { tools } });
      }
      requests.push(`tools/call:${body.params.name}`);
      const args = body.params.arguments;
      toolCalls.push({ tool: body.params.name, dsl: args.dsl, args, headers: init?.headers as Record<string, string> });
      if (world.rejectLocale && "locale" in args) return json({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "Invalid params: locale" } });
      const handler = world.tool ?? defaultTool;
      return rpcReply(init, world.legacy ? (tool, dsl, a) => handler(tool, dsl, { ...a, style: undefined }) : handler);
    }
    const p = url.pathname.replace("/repos/o/r", "");
    if (method !== "GET") {
      posted.push({ method, url: p, body: (JSON.parse(String(init?.body)) as { body: string }).body });
      return json({}, world.commentStatus ?? 201);
    }
    if (p === "/pulls/7/files") return json(world.files);
    if (p.startsWith("/compare/")) return json({ merge_base_commit: { sha: "merge" } });
    if (p === "/issues/7/comments") return json(world.comments);
    if (p.startsWith("/contents/")) {
      const key = `${url.searchParams.get("ref")}:${decodeURIComponent(p.slice("/contents/".length))}`;
      const content = world.contents[key];
      return content === undefined ? new Response("missing", { status: 404 }) : new Response(content);
    }
    return json({}, 404);
  };

  return {
    io,
    fetch: fakeFetch as typeof fetch,
    posted,
    toolCalls,
    requests,
    outputs: () => {
      const out: Record<string, string> = {};
      for (const m of readFileSync(path.join(dir, "out"), "utf8").matchAll(/^(\w+)<<(\S+)\n([\s\S]*?)\n?\2$/gm)) out[m[1] ?? ""] = m[3] ?? "";
      return out;
    },
    summary: () => readFileSync(path.join(dir, "summary"), "utf8"),
  };
}
