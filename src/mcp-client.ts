// Stateless client for the AniMark MCP endpoint: one tool call = one JSON-RPC `tools/call` POST.
// Parsing, linting and rendering all happen on the server.
import { redact } from "./actions-io";
import type { Theme } from "./inputs";

/** Server limits (src/server/mcp): DSL characters and request body bytes. */
export const MAX_DSL_CHARS = 100_000;
export const MAX_BODY_BYTES = 256 * 1024;
const SSO_REQUIRED_MESSAGE = "Organization enforces SSO. Please sign in via your organization's SAML SSO and generate a new API token.";

const PRICING_URL = "https://www.animark.org/pricing";
const KEY_HINT = "Check that the ANIMARK_API_KEY repository secret exists and is passed as `api_key`.";
const PLAN_MESSAGES: Record<string, string> = {
  FREE_PROJECT_LIMIT_REACHED: `The free plan project limit has been reached. Upgrade at ${PRICING_URL} or use another API key.`,
  TEAM_SUBSCRIPTION_REQUIRED: `This API key needs an active team subscription. See ${PRICING_URL}.`,
};

export type McpErrorKind = "config" | "too-large" | "timeout" | "network" | "rate-limit" | "plan" | "auth" | "server" | "bad-response";

export class McpError extends Error {
  constructor(
    readonly kind: McpErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "McpError";
  }
}

export interface DslIssue {
  line?: number;
  column?: number;
  code?: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  diagramType?: string;
  errors: DslIssue[];
  warnings: DslIssue[];
}

export interface LintDiagnostic {
  ruleId: string;
  severity: "error" | "warning" | "info";
  message: string;
  line?: number;
  remediation?: string;
}

export interface LintResult {
  diagnostics: LintDiagnostic[];
  suppressedCount: number;
  notices: { code: string; message: string }[];
}

export interface RenderResult {
  valid: boolean;
  diagramType?: string;
  svg?: string;
  /** base64; the server omits it above 2 MiB */
  png?: string;
  studioUrl?: string;
  width?: number;
  height?: number;
}

export interface McpClientOptions {
  apiUrl: string;
  apiKey?: string;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  timeoutMs?: number;
  maxAttempts?: number;
}

const BACKOFF_BASE_MS = 1000;
const MAX_WAIT_MS = 65_000;

export function normalizeApiUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new McpError("config", "api_url is not a valid URL.");
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) throw new McpError("config", "api_url must use https.");
  if (url.username || url.password || url.search || url.hash) throw new McpError("config", "api_url must not contain credentials, a query string or a fragment.");
  return url.toString().replace(/\/+$/, "");
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Gateways in front of private deployments may answer with SSE instead of JSON. */
function rpcMessage(text: string, contentType: string, id: number): unknown {
  if (!contentType.includes("text/event-stream")) return parseJson(text);
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    const message = parseJson(data) as { id?: unknown } | null;
    if (message?.id === id) return message;
  }
  return null;
}

const issues = (v: unknown): DslIssue[] => (Array.isArray(v) ? v.filter((i): i is DslIssue => typeof (i as DslIssue | null)?.message === "string") : []);

interface ToolReply {
  data: Record<string, unknown>;
  content: { type?: string; data?: string }[];
}

interface Attempt {
  error: McpError;
  retryable: boolean;
  retryAfterMs?: number;
}

export class McpClient {
  private nextId = 1;
  /** After one call exhausts its retries, later calls try once so an outage cannot stall the job for hours. */
  private degraded = false;
  private readonly url: string;

  constructor(private readonly options: McpClientOptions) {
    this.url = normalizeApiUrl(options.apiUrl);
  }

  async validate(dsl: string): Promise<ValidationResult> {
    const { data } = await this.call("validate_dsl", { dsl });
    if (typeof data.valid !== "boolean") throw new McpError("bad-response", "The service returned no validation verdict.");
    return {
      valid: data.valid,
      ...(typeof data.diagramType === "string" ? { diagramType: data.diagramType } : {}),
      errors: issues(data.errors),
      warnings: issues(data.warnings),
    };
  }

  async lint(dsl: string): Promise<LintResult> {
    const { data } = await this.call("lint_architecture", { dsl });
    if (!Array.isArray(data.diagnostics)) throw new McpError("bad-response", "The service returned no lint diagnostics.");
    return {
      diagnostics: data.diagnostics as LintDiagnostic[],
      suppressedCount: typeof data.suppressedCount === "number" ? data.suppressedCount : 0,
      notices: Array.isArray(data.notices) ? (data.notices as LintResult["notices"]) : [],
    };
  }

  async render(dsl: string, theme: Theme): Promise<RenderResult> {
    const { data, content } = await this.call("render_diagram", { dsl, theme });
    const png = content.find((c) => c.type === "image")?.data;
    return {
      valid: data.valid === true,
      ...(typeof data.diagramType === "string" ? { diagramType: data.diagramType } : {}),
      ...(typeof data.svg === "string" && data.svg.startsWith("<svg") ? { svg: data.svg } : {}),
      ...(png ? { png } : {}),
      ...(typeof data.studioUrl === "string" && /^https:\/\/[^\s()<>|]+$/.test(data.studioUrl) ? { studioUrl: data.studioUrl } : {}),
      ...(typeof data.width === "number" ? { width: data.width } : {}),
      ...(typeof data.height === "number" ? { height: data.height } : {}),
    };
  }

  private async call(tool: string, args: { dsl: string; theme?: Theme }): Promise<ToolReply> {
    if (args.dsl.length > MAX_DSL_CHARS) throw new McpError("too-large", `The diagram exceeds ${MAX_DSL_CHARS} characters.`);
    const id = this.nextId++;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: tool, arguments: args } });
    if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) throw new McpError("too-large", `The request exceeds ${MAX_BODY_BYTES / 1024} KiB.`);

    const attempts = this.degraded ? 1 : (this.options.maxAttempts ?? 4);
    for (let attempt = 1; ; attempt++) {
      const outcome = await this.send(id, body);
      if ("data" in outcome) {
        this.degraded = false;
        return outcome;
      }
      if (!outcome.retryable) throw outcome.error;
      if (attempt >= attempts) {
        this.degraded = true;
        throw outcome.error;
      }
      const backoff = BACKOFF_BASE_MS * 2 ** (attempt - 1);
      await this.options.sleep(Math.min(MAX_WAIT_MS, Math.max(backoff, outcome.retryAfterMs ?? 0)));
    }
  }

  private async send(id: number, body: string): Promise<ToolReply | Attempt> {
    const timeoutMs = this.options.timeoutMs ?? 60_000;
    let res: Response;
    let text: string;
    try {
      res = await this.options.fetch(this.url, {
        method: "POST",
        // A redirect must not carry the Authorization header elsewhere.
        redirect: "error",
        headers: {
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
          "User-Agent": "animark-github-action",
          ...(this.options.apiKey ? { Authorization: `Bearer ${this.options.apiKey}` } : {}),
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await res.text();
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      return {
        retryable: true,
        error: timedOut
          ? new McpError("timeout", `The AniMark service did not answer within ${timeoutMs / 1000}s.`)
          : new McpError("network", `Cannot reach the AniMark service (${redact(e instanceof Error ? e.message : String(e))}).`),
      };
    }
    // plan / quota problems can arrive as 402, 403 or 429; retrying never helps
    const planCode = Object.keys(PLAN_MESSAGES).find((c) => text.includes(c));
    if (planCode) return { retryable: false, error: new McpError("plan", PLAN_MESSAGES[planCode] ?? PRICING_URL) };
    if (res.status === 402) return { retryable: false, error: new McpError("plan", `The service requires a paid plan (HTTP 402). See ${PRICING_URL}.`) };
    if (res.status === 429) {
      const seconds = Number(res.headers.get("retry-after"));
      return { retryable: true, retryAfterMs: seconds > 0 ? seconds * 1000 : 30_000, error: new McpError("rate-limit", `Rate limited by the AniMark service (HTTP 429). Set api_key (ANIMARK_API_KEY) for a higher quota, see ${PRICING_URL}.`) };
    }
    // the code may arrive as a JSON field, inside a JSON-RPC error or as plain text from a gateway
    if (res.status === 403 && text.includes("SSO_REQUIRED")) return { retryable: false, error: new McpError("auth", SSO_REQUIRED_MESSAGE) };
    if (res.status === 401 || res.status === 403) return { retryable: false, error: new McpError("auth", `The service rejected the request (HTTP ${res.status}). ${KEY_HINT}`) };
    if (res.status === 413) return { retryable: false, error: new McpError("too-large", "The service rejected the diagram as too large (HTTP 413).") };
    if (!res.ok) return { retryable: res.status >= 500, error: new McpError("server", `The AniMark service returned HTTP ${res.status}.`) };

    const rpc = rpcMessage(text, res.headers.get("content-type") ?? "", id) as
      | { result?: { structuredContent?: Record<string, unknown>; content?: ToolReply["content"]; isError?: boolean }; error?: { message?: string } }
      | null;
    if (rpc?.error) return { retryable: false, error: new McpError("server", `The AniMark service reported: ${rpc.error.message ?? "unknown error"}`) };
    const data = rpc?.result?.structuredContent;
    if (!data) return { retryable: false, error: new McpError("bad-response", "The endpoint did not return an MCP tool result.") };
    if (rpc.result?.isError) return { retryable: false, error: new McpError("server", "The AniMark service could not process the diagram.") };
    return { data, content: rpc.result?.content ?? [] };
  }
}
