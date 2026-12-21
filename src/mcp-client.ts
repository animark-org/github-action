// Stateless client for the Animark MCP endpoint: one tool call = one JSON-RPC `tools/call` POST.
// Parsing, linting and rendering all happen on the server.
import { redact } from "./actions-io";
import type { Locale, Theme } from "./inputs";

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

/** Shown when a 429 carries no readable `code`. Without an API key the public endpoint counts per IP address; hosted runners share addresses. */
export const RATE_LIMIT_HINT =
  "The public Animark endpoint limits requests per IP address, and GitHub-hosted runners share IP addresses. Change fewer diagrams per pull request, set on_service_error: pass, or run a private animark-runner (api_url, self-hosted runner).";
const RATE_LIMIT_MESSAGE = `Rate limited by the Animark service (HTTP 429). ${RATE_LIMIT_HINT}`;
const ANONYMOUS_RATE_LIMIT_MESSAGE =
  "Rate limited by the Animark service (HTTP 429): no API key was sent, so the public endpoint counts requests per IP address (60 per minute) and hosted runners share addresses. Create an API key, store it as the ANIMARK_API_KEY secret and pass it as `api_key: ${{ secrets.ANIMARK_API_KEY }}`: requests are then counted per account and plan instead.";
const INVALID_KEY_MESSAGE =
  "The service rejected the API key (HTTP 401, invalid_api_key). Check the ANIMARK_API_KEY secret, or generate a new key and update the secret.";

/**
 * The JSON error body of animark-web `mcpErrorBody` (src/server/mcp/quota.ts:65-80): `code` (lower case string), `plan`
 * (`free` | `pro` | `team` | null) and `upgradeUrl` sit at the top level; `error.code` is the number -32000, so only
 * string values count. Nested placements are tolerated.
 */
function errorBody(text: string): { code?: string; plan?: string; upgradeUrl?: string } {
  const root = parseJson(text) as Record<string, unknown> | null;
  if (!root || typeof root !== "object") return {};
  const error = root.error && typeof root.error === "object" ? (root.error as Record<string, unknown>) : undefined;
  const data = error?.data && typeof error.data === "object" ? (error.data as Record<string, unknown>) : undefined;
  const pick = (key: string): string | undefined => {
    for (const o of [root, error, data]) if (typeof o?.[key] === "string") return o[key] as string;
    return undefined;
  };
  return { code: pick("code"), plan: pick("plan"), upgradeUrl: pick("upgradeUrl") };
}

const PLAN_LABEL: Record<string, string> = { free: "Free", pro: "Pro", team: "Team" };

function quotaMessage(body: { plan?: string; upgradeUrl?: string }): string {
  const plan = body.plan ? PLAN_LABEL[body.plan.toLowerCase()] : undefined;
  const upgrade = body.upgradeUrl && /^https:\/\/[^\s()<>|]+$/.test(body.upgradeUrl) ? body.upgradeUrl : PRICING_URL;
  return `Rate limited by the Animark service (HTTP 429, plan_quota_exhausted): ${plan ? `the ${plan} plan's` : "the API key's plan"} request limit per minute is reached. Upgrade at ${upgrade} for a higher limit.`;
}

export type McpErrorKind = "config" | "too-large" | "timeout" | "network" | "rate-limit" | "quota" | "plan" | "auth" | "server" | "bad-response" | "rejected";

export class McpError extends Error {
  constructor(
    readonly kind: McpErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "McpError";
  }
}

export type IssueSeverity = "error" | "warning" | "info";

export interface DslIssue {
  line?: number;
  column?: number;
  code?: string;
  message: string;
  /** Only style rules carry these three; the engine's own warnings have none. */
  severity?: IssueSeverity;
  fix?: string;
  docs?: string;
}

/** What the backend declares in `tools/list`. */
export interface Capabilities {
  /** `validate_dsl` accepts `style`. Older backends silently drop it, so only the schema tells. */
  style: boolean;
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

const SEVERITIES: readonly string[] = ["error", "warning", "info"];

function issues(v: unknown): DslIssue[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((i): i is DslIssue => typeof (i as DslIssue | null)?.message === "string")
    .map((i) => ({
      message: i.message,
      ...(typeof i.line === "number" ? { line: i.line } : {}),
      ...(typeof i.column === "number" ? { column: i.column } : {}),
      ...(typeof i.code === "string" ? { code: i.code } : {}),
      ...(typeof i.severity === "string" && SEVERITIES.includes(i.severity) ? { severity: i.severity } : {}),
      ...(typeof i.fix === "string" && i.fix ? { fix: i.fix } : {}),
      ...(typeof i.docs === "string" && i.docs ? { docs: i.docs } : {}),
    }));
}

interface ToolReply {
  data: Record<string, unknown>;
  content: { type?: string; data?: string }[];
}

type RpcResult = Record<string, unknown>;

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
  private capabilitiesPromise?: Promise<Capabilities>;
  private localeRejected = false;

  constructor(private readonly options: McpClientOptions) {
    this.url = normalizeApiUrl(options.apiUrl);
  }

  /** True once a backend refused `locale`: previews then use the backend's default language. */
  get localeIgnored(): boolean {
    return this.localeRejected;
  }

  /** One `tools/list` per run, shared by every file (a failure is shared too). */
  capabilities(): Promise<Capabilities> {
    this.capabilitiesPromise ??= this.probe();
    return this.capabilitiesPromise;
  }

  private async probe(): Promise<Capabilities> {
    let result: RpcResult;
    try {
      result = await this.request("tools/list", {});
    } catch (e) {
      // A backend that does not know the method cannot know `style` either.
      if (e instanceof McpError && e.kind === "rejected") return { style: false };
      throw e;
    }
    const tools = Array.isArray(result.tools) ? (result.tools as { name?: unknown; inputSchema?: { properties?: Record<string, { type?: unknown }> } }[]) : [];
    const validate = tools.find((t) => t?.name === "validate_dsl");
    return { style: validate?.inputSchema?.properties?.style?.type === "boolean" };
  }

  async validate(dsl: string, style = false): Promise<ValidationResult> {
    const { data } = await this.call("validate_dsl", { dsl, ...(style ? { style: true } : {}) });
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

  async render(dsl: string, theme: Theme, locale?: Locale): Promise<RenderResult> {
    const sendLocale = locale !== undefined && !this.localeRejected;
    try {
      return await this.renderCall(dsl, theme, sendLocale ? locale : undefined);
    } catch (e) {
      if (!sendLocale || !(e instanceof McpError) || e.kind !== "rejected") throw e;
    }
    // An older backend refused the argument: retry once without it and remember.
    this.localeRejected = true;
    try {
      return await this.renderCall(dsl, theme);
    } catch (e) {
      // The diagram, not the locale, was the problem.
      this.localeRejected = false;
      throw e;
    }
  }

  private async renderCall(dsl: string, theme: Theme, locale?: Locale): Promise<RenderResult> {
    const { data, content } = await this.call("render_diagram", { dsl, theme, ...(locale ? { locale } : {}) });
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

  private async call(tool: string, args: { dsl: string } & Record<string, unknown>): Promise<ToolReply> {
    if (args.dsl.length > MAX_DSL_CHARS) throw new McpError("too-large", `The diagram exceeds ${MAX_DSL_CHARS} characters.`);
    const result = await this.request("tools/call", { name: tool, arguments: args });
    const data = result.structuredContent;
    if (!data || typeof data !== "object") throw new McpError("bad-response", "The endpoint did not return an MCP tool result.");
    if (result.isError) throw new McpError("server", "The Animark service could not process the diagram.");
    return { data: data as Record<string, unknown>, content: Array.isArray(result.content) ? (result.content as ToolReply["content"]) : [] };
  }

  private async request(method: string, params: unknown): Promise<RpcResult> {
    const id = this.nextId++;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) throw new McpError("too-large", `The request exceeds ${MAX_BODY_BYTES / 1024} KiB.`);

    const attempts = this.degraded ? 1 : (this.options.maxAttempts ?? 4);
    for (let attempt = 1; ; attempt++) {
      const outcome = await this.send(id, body);
      if ("result" in outcome) {
        this.degraded = false;
        return outcome.result;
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

  private async send(id: number, body: string): Promise<{ result: RpcResult } | Attempt> {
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
          ? new McpError("timeout", `The Animark service did not answer within ${timeoutMs / 1000}s.`)
          : new McpError("network", `Cannot reach the Animark service (${redact(e instanceof Error ? e.message : String(e))}).`),
      };
    }
    // plan / quota problems can arrive as 402, 403 or 429; retrying never helps
    const planCode = Object.keys(PLAN_MESSAGES).find((c) => text.includes(c));
    if (planCode) return { retryable: false, error: new McpError("plan", PLAN_MESSAGES[planCode] ?? PRICING_URL) };
    const errBody = errorBody(text);
    if (res.status === 401 && errBody.code === "invalid_api_key") return { retryable: false, error: new McpError("auth", INVALID_KEY_MESSAGE) };
    if (res.status === 402) return { retryable: false, error: new McpError("plan", `The service requires a paid plan (HTTP 402). See ${PRICING_URL}.`) };
    if (res.status === 429) {
      const seconds = Number(res.headers.get("retry-after"));
      return { retryable: true, retryAfterMs: seconds > 0 ? seconds * 1000 : 30_000, error: errBody.code === "plan_quota_exhausted" ? new McpError("quota", quotaMessage(errBody)) : new McpError("rate-limit", errBody.code === "anonymous_ip_limit" ? ANONYMOUS_RATE_LIMIT_MESSAGE : RATE_LIMIT_MESSAGE) };
    }
    // the code may arrive as a JSON field, inside a JSON-RPC error or as plain text from a gateway
    if (res.status === 403 && text.includes("SSO_REQUIRED")) return { retryable: false, error: new McpError("auth", SSO_REQUIRED_MESSAGE) };
    if (res.status === 401 || res.status === 403) return { retryable: false, error: new McpError("auth", `The service rejected the request (HTTP ${res.status}). ${KEY_HINT}`) };
    if (res.status === 413) return { retryable: false, error: new McpError("too-large", "The service rejected the diagram as too large (HTTP 413).") };
    if (res.status === 400 || res.status === 422) return { retryable: false, error: new McpError("rejected", `The Animark service rejected the request (HTTP ${res.status}).`) };
    if (!res.ok) return { retryable: res.status >= 500, error: new McpError("server", `The Animark service returned HTTP ${res.status}.`) };

    const rpc = rpcMessage(text, res.headers.get("content-type") ?? "", id) as { result?: RpcResult; error?: { code?: number; message?: string } } | null;
    if (rpc?.error) {
      // -32601 method not found, -32602 invalid params: the backend does not know what was asked.
      const kind = rpc.error.code === -32601 || rpc.error.code === -32602 ? "rejected" : "server";
      return { retryable: false, error: new McpError(kind, `The Animark service reported: ${rpc.error.message ?? "unknown error"}`) };
    }
    if (!rpc?.result || typeof rpc.result !== "object") return { retryable: false, error: new McpError("bad-response", "The endpoint did not return an MCP tool result.") };
    return { result: rpc.result };
  }
}
