// src/actions-io.ts
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
var getInput = (io2, name) => (io2.env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();
function redact(s) {
  return s.replace(/\bamk_[A-Za-z0-9_-]{4,}/g, "***").replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer ***");
}
var escapeData = (s) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
var escapeProperty = (s) => escapeData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
function annotate(io2, level, message, at = {}) {
  const props = [at.file ? `file=${escapeProperty(at.file)}` : "", at.file && at.line ? `line=${at.line}` : ""].filter(Boolean).join(",");
  io2.write(`::${level}${props ? ` ${props}` : ""}::${escapeData(redact(message))}`);
}
function info(io2, message) {
  io2.write(redact(message).replace(/[\r\n]+/g, " ").replace(/^::/, ": :"));
}
function mask(io2, secret) {
  if (secret) io2.write(`::add-mask::${escapeData(secret)}`);
}
function setOutput(io2, name, value) {
  const file = io2.env.GITHUB_OUTPUT;
  if (!file) return;
  const delimiter = `animark_${randomUUID()}`;
  appendFileSync(file, `${name}<<${delimiter}
${value}
${delimiter}
`, "utf8");
}
function writeJobSummary(io2, markdown) {
  const file = io2.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${redact(markdown)}
`, "utf8");
}

// src/main.ts
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path2 from "node:path";

// src/dsl-diff.ts
var MAX_LCS_CELLS = 4e6;
var CONTEXT = 2;
var CONNECTION = /-{1,2}>|<-{1,2}|==>|-\.->| -x /;
var lines = (s) => s === "" ? [] : s.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
function diffLines(a, b) {
  if (a.length * b.length > MAX_LCS_CELLS) {
    return [...a.map((text) => ({ kind: "-", text })), ...b.map((text) => ({ kind: "+", text }))];
  }
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  const at = (i2, j2) => table[i2 * width + j2] ?? 0;
  for (let i2 = a.length - 1; i2 >= 0; i2--) {
    for (let j2 = b.length - 1; j2 >= 0; j2--) table[i2 * width + j2] = a[i2] === b[j2] ? at(i2 + 1, j2 + 1) + 1 : Math.max(at(i2 + 1, j2), at(i2, j2 + 1));
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      ops.push({ kind: " ", text: a[i] ?? "" });
      i++;
      j++;
    } else if (i < a.length && (j >= b.length || at(i + 1, j) >= at(i, j + 1))) ops.push({ kind: "-", text: a[i++] ?? "" });
    else ops.push({ kind: "+", text: b[j++] ?? "" });
  }
  return ops;
}
function diffDsl(before, after) {
  const a = lines(before);
  const b = lines(after);
  const ops = diffLines(a, b);
  const count = (kind, filter) => ops.filter((o) => o.kind === kind && (!filter || filter.test(o.text))).length;
  const keep = /* @__PURE__ */ new Set();
  ops.forEach((o, i) => {
    if (o.kind !== " ") for (let k = Math.max(0, i - CONTEXT); k <= Math.min(ops.length - 1, i + CONTEXT); k++) keep.add(k);
  });
  const patch = [];
  let last = -1;
  for (const i of [...keep].sort((x, y) => x - y)) {
    if (i > last + 1 && patch.length) patch.push("@@");
    const op = ops[i];
    if (op) patch.push(`${op.kind}${op.text}`);
    last = i;
  }
  return {
    added: count("+"),
    removed: count("-"),
    connectionsAdded: count("+", CONNECTION),
    connectionsRemoved: count("-", CONNECTION),
    beforeLines: a.length,
    afterLines: b.length,
    patch: patch.join("\n")
  };
}

// src/mcp-client.ts
var MAX_DSL_CHARS = 1e5;
var MAX_BODY_BYTES = 256 * 1024;
var SSO_REQUIRED_MESSAGE = "Organization enforces SSO. Please sign in via your organization's SAML SSO and generate a new API token.";
var PRICING_URL = "https://www.animark.org/pricing";
var KEY_HINT = "Check that the ANIMARK_API_KEY repository secret exists and is passed as `api_key`.";
var PLAN_MESSAGES = {
  FREE_PROJECT_LIMIT_REACHED: `The free plan project limit has been reached. Upgrade at ${PRICING_URL} or use another API key.`,
  TEAM_SUBSCRIPTION_REQUIRED: `This API key needs an active team subscription. See ${PRICING_URL}.`
};
var RATE_LIMIT_HINT = "The public AniMark endpoint limits requests per IP address, and GitHub-hosted runners share IP addresses. Change fewer diagrams per pull request, set on_service_error: pass, or run a private animark-runner (api_url, self-hosted runner).";
var RATE_LIMIT_MESSAGE = `Rate limited by the AniMark service (HTTP 429). ${RATE_LIMIT_HINT}`;
var ANONYMOUS_RATE_LIMIT_MESSAGE = "Rate limited by the AniMark service (HTTP 429): no API key was sent, so the public endpoint counts requests per IP address (60 per minute) and hosted runners share addresses. Create an API key, store it as the ANIMARK_API_KEY secret and pass it as `api_key: ${{ secrets.ANIMARK_API_KEY }}`: requests are then counted per account and plan instead.";
var INVALID_KEY_MESSAGE = "The service rejected the API key (HTTP 401, invalid_api_key). Check the ANIMARK_API_KEY secret, or generate a new key and update the secret.";
function errorBody(text) {
  const root = parseJson(text);
  if (!root || typeof root !== "object") return {};
  const error = root.error && typeof root.error === "object" ? root.error : void 0;
  const data = error?.data && typeof error.data === "object" ? error.data : void 0;
  const pick = (key) => {
    for (const o of [root, error, data]) if (typeof o?.[key] === "string") return o[key];
    return void 0;
  };
  return { code: pick("code"), plan: pick("plan"), upgradeUrl: pick("upgradeUrl") };
}
var PLAN_LABEL = { free: "Free", pro: "Pro", team: "Team" };
function quotaMessage(body) {
  const plan = body.plan ? PLAN_LABEL[body.plan.toLowerCase()] : void 0;
  const upgrade = body.upgradeUrl && /^https:\/\/[^\s()<>|]+$/.test(body.upgradeUrl) ? body.upgradeUrl : PRICING_URL;
  return `Rate limited by the AniMark service (HTTP 429, plan_quota_exhausted): ${plan ? `the ${plan} plan's` : "the API key's plan"} request limit per minute is reached. Upgrade at ${upgrade} for a higher limit.`;
}
var McpError = class extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
    this.name = "McpError";
  }
};
var BACKOFF_BASE_MS = 1e3;
var MAX_WAIT_MS = 65e3;
function normalizeApiUrl(raw) {
  let url;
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
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
function rpcMessage(text, contentType, id) {
  if (!contentType.includes("text/event-stream")) return parseJson(text);
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
    const message = parseJson(data);
    if (message?.id === id) return message;
  }
  return null;
}
var SEVERITIES = ["error", "warning", "info"];
function issues(v) {
  if (!Array.isArray(v)) return [];
  return v.filter((i) => typeof i?.message === "string").map((i) => ({
    message: i.message,
    ...typeof i.line === "number" ? { line: i.line } : {},
    ...typeof i.column === "number" ? { column: i.column } : {},
    ...typeof i.code === "string" ? { code: i.code } : {},
    ...typeof i.severity === "string" && SEVERITIES.includes(i.severity) ? { severity: i.severity } : {},
    ...typeof i.fix === "string" && i.fix ? { fix: i.fix } : {},
    ...typeof i.docs === "string" && i.docs ? { docs: i.docs } : {}
  }));
}
var McpClient = class {
  constructor(options) {
    this.options = options;
    this.nextId = 1;
    /** After one call exhausts its retries, later calls try once so an outage cannot stall the job for hours. */
    this.degraded = false;
    this.localeRejected = false;
    this.url = normalizeApiUrl(options.apiUrl);
  }
  /** True once a backend refused `locale`: previews then use the backend's default language. */
  get localeIgnored() {
    return this.localeRejected;
  }
  /** One `tools/list` per run, shared by every file (a failure is shared too). */
  capabilities() {
    this.capabilitiesPromise ??= this.probe();
    return this.capabilitiesPromise;
  }
  async probe() {
    let result;
    try {
      result = await this.request("tools/list", {});
    } catch (e) {
      if (e instanceof McpError && e.kind === "rejected") return { style: false };
      throw e;
    }
    const tools = Array.isArray(result.tools) ? result.tools : [];
    const validate = tools.find((t) => t?.name === "validate_dsl");
    return { style: validate?.inputSchema?.properties?.style?.type === "boolean" };
  }
  async validate(dsl, style = false) {
    const { data } = await this.call("validate_dsl", { dsl, ...style ? { style: true } : {} });
    if (typeof data.valid !== "boolean") throw new McpError("bad-response", "The service returned no validation verdict.");
    return {
      valid: data.valid,
      ...typeof data.diagramType === "string" ? { diagramType: data.diagramType } : {},
      errors: issues(data.errors),
      warnings: issues(data.warnings)
    };
  }
  async lint(dsl) {
    const { data } = await this.call("lint_architecture", { dsl });
    if (!Array.isArray(data.diagnostics)) throw new McpError("bad-response", "The service returned no lint diagnostics.");
    return {
      diagnostics: data.diagnostics,
      suppressedCount: typeof data.suppressedCount === "number" ? data.suppressedCount : 0,
      notices: Array.isArray(data.notices) ? data.notices : []
    };
  }
  async render(dsl, theme, locale) {
    const sendLocale = locale !== void 0 && !this.localeRejected;
    try {
      return await this.renderCall(dsl, theme, sendLocale ? locale : void 0);
    } catch (e) {
      if (!sendLocale || !(e instanceof McpError) || e.kind !== "rejected") throw e;
    }
    this.localeRejected = true;
    try {
      return await this.renderCall(dsl, theme);
    } catch (e) {
      this.localeRejected = false;
      throw e;
    }
  }
  async renderCall(dsl, theme, locale) {
    const { data, content } = await this.call("render_diagram", { dsl, theme, ...locale ? { locale } : {} });
    const png = content.find((c) => c.type === "image")?.data;
    return {
      valid: data.valid === true,
      ...typeof data.diagramType === "string" ? { diagramType: data.diagramType } : {},
      ...typeof data.svg === "string" && data.svg.startsWith("<svg") ? { svg: data.svg } : {},
      ...png ? { png } : {},
      ...typeof data.studioUrl === "string" && /^https:\/\/[^\s()<>|]+$/.test(data.studioUrl) ? { studioUrl: data.studioUrl } : {},
      ...typeof data.width === "number" ? { width: data.width } : {},
      ...typeof data.height === "number" ? { height: data.height } : {}
    };
  }
  async call(tool, args) {
    if (args.dsl.length > MAX_DSL_CHARS) throw new McpError("too-large", `The diagram exceeds ${MAX_DSL_CHARS} characters.`);
    const result = await this.request("tools/call", { name: tool, arguments: args });
    const data = result.structuredContent;
    if (!data || typeof data !== "object") throw new McpError("bad-response", "The endpoint did not return an MCP tool result.");
    if (result.isError) throw new McpError("server", "The AniMark service could not process the diagram.");
    return { data, content: Array.isArray(result.content) ? result.content : [] };
  }
  async request(method, params) {
    const id = this.nextId++;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) throw new McpError("too-large", `The request exceeds ${MAX_BODY_BYTES / 1024} KiB.`);
    const attempts = this.degraded ? 1 : this.options.maxAttempts ?? 4;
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
  async send(id, body) {
    const timeoutMs = this.options.timeoutMs ?? 6e4;
    let res;
    let text;
    try {
      res = await this.options.fetch(this.url, {
        method: "POST",
        // A redirect must not carry the Authorization header elsewhere.
        redirect: "error",
        headers: {
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
          "User-Agent": "animark-github-action",
          ...this.options.apiKey ? { Authorization: `Bearer ${this.options.apiKey}` } : {}
        },
        body,
        signal: AbortSignal.timeout(timeoutMs)
      });
      text = await res.text();
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      return {
        retryable: true,
        error: timedOut ? new McpError("timeout", `The AniMark service did not answer within ${timeoutMs / 1e3}s.`) : new McpError("network", `Cannot reach the AniMark service (${redact(e instanceof Error ? e.message : String(e))}).`)
      };
    }
    const planCode = Object.keys(PLAN_MESSAGES).find((c) => text.includes(c));
    if (planCode) return { retryable: false, error: new McpError("plan", PLAN_MESSAGES[planCode] ?? PRICING_URL) };
    const errBody = errorBody(text);
    if (res.status === 401 && errBody.code === "invalid_api_key") return { retryable: false, error: new McpError("auth", INVALID_KEY_MESSAGE) };
    if (res.status === 402) return { retryable: false, error: new McpError("plan", `The service requires a paid plan (HTTP 402). See ${PRICING_URL}.`) };
    if (res.status === 429) {
      const seconds = Number(res.headers.get("retry-after"));
      return { retryable: true, retryAfterMs: seconds > 0 ? seconds * 1e3 : 3e4, error: errBody.code === "plan_quota_exhausted" ? new McpError("quota", quotaMessage(errBody)) : new McpError("rate-limit", errBody.code === "anonymous_ip_limit" ? ANONYMOUS_RATE_LIMIT_MESSAGE : RATE_LIMIT_MESSAGE) };
    }
    if (res.status === 403 && text.includes("SSO_REQUIRED")) return { retryable: false, error: new McpError("auth", SSO_REQUIRED_MESSAGE) };
    if (res.status === 401 || res.status === 403) return { retryable: false, error: new McpError("auth", `The service rejected the request (HTTP ${res.status}). ${KEY_HINT}`) };
    if (res.status === 413) return { retryable: false, error: new McpError("too-large", "The service rejected the diagram as too large (HTTP 413).") };
    if (res.status === 400 || res.status === 422) return { retryable: false, error: new McpError("rejected", `The AniMark service rejected the request (HTTP ${res.status}).`) };
    if (!res.ok) return { retryable: res.status >= 500, error: new McpError("server", `The AniMark service returned HTTP ${res.status}.`) };
    const rpc = rpcMessage(text, res.headers.get("content-type") ?? "", id);
    if (rpc?.error) {
      const kind = rpc.error.code === -32601 || rpc.error.code === -32602 ? "rejected" : "server";
      return { retryable: false, error: new McpError(kind, `The AniMark service reported: ${rpc.error.message ?? "unknown error"}`) };
    }
    if (!rpc?.result || typeof rpc.result !== "object") return { retryable: false, error: new McpError("bad-response", "The endpoint did not return an MCP tool result.") };
    return { result: rpc.result };
  }
};

// src/comment.ts
var COMMENT_MARKER = "<!-- animark-pr-diagram-diff -->";
var COMMENT_BUDGET = 58e3;
var esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n/g, " ").replace(/[\\`*_[\]|~]/g, "\\$&").replace(/@/g, "@\u200B");
var SAFE_URL = /^https:\/\/[^\s()<>|]+$/;
function fixCell(d) {
  const parts = [];
  if (d.remediation) parts.push(esc(d.remediation));
  if (d.docs && SAFE_URL.test(d.docs)) parts.push(`[docs](${d.docs})`);
  return parts.length ? parts.join(" ") : "\u2014";
}
var code = (s) => `<code>${esc(s)}</code>`;
var STATUS = { added: "Added", modified: "Modified", deleted: "Deleted", renamed: "Renamed" };
var ICON = { error: "\u{1F534} error", warning: "\u{1F7E1} warning", info: "\u{1F535} info" };
var ORDER = { error: 0, warning: 1, info: 2 };
function diagnosticsTable(diagnostics, limit) {
  if (diagnostics.length === 0) return "";
  const sorted = [...diagnostics].sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || (a.line ?? 0) - (b.line ?? 0));
  const rows = sorted.slice(0, limit).map((d) => `| ${d.ruleId.replace(/[^A-Za-z0-9_.-]/g, "")} | ${ICON[d.severity]} | ${d.line ?? "\u2014"} | ${esc(d.message)} | ${fixCell(d)} |`);
  const omitted = sorted.length - rows.length;
  return [
    "| Rule | Severity | Line | Problem | Suggested fix |",
    "|---|---|---|---|---|",
    ...rows,
    ...omitted > 0 ? ["", `_${omitted} more diagnostics omitted here; see the job annotations and summary._`] : []
  ].join("\n");
}
function sectionHead(f, rowLimit) {
  const { change, check } = f;
  const type = check.diagramType ?? f.after.render?.diagramType ?? f.before.render?.diagramType;
  const renamed = change.previousPath ? ` (from ${code(change.previousPath)})` : "";
  const out = [`### ${code(change.path)}`, `**${STATUS[change.status]}**${renamed}${type ? ` \xB7 ${esc(type)}` : ""}`];
  if (check.unchecked) out.push(`> \u26A0\uFE0F Not checked: ${esc(check.unchecked)}`);
  if (check.suppressedCount > 0) out.push(`_${check.suppressedCount} diagnostic(s) suppressed by \`arch-lint-disable\` comments._`);
  const table = diagnosticsTable(check.diagnostics, rowLimit);
  if (table) out.push(table);
  else if (!check.unchecked && change.status !== "deleted") out.push("\u2705 No problems found.");
  return out.join("\n\n");
}
function previewCell(side, exists, absent) {
  if (!exists) return `_${absent}_`;
  const r = side.render;
  if (!r?.valid) return `_Preview unavailable${side.renderError ? `: ${esc(side.renderError)}` : ""}_`;
  const size = r.width && r.height ? ` (${r.width}\xD7${r.height})` : "";
  return r.studioUrl ? `[Open animated preview](${r.studioUrl})${size}` : `Rendered${size}; too large for a preview link`;
}
function changeSummary(change) {
  const d = diffDsl(change.before, change.after);
  return `+${d.added} / \u2212${d.removed} lines (${d.beforeLines} \u2192 ${d.afterLines}), connections +${d.connectionsAdded} / \u2212${d.connectionsRemoved}`;
}
function visualBlock(f, previews = true) {
  const { change } = f;
  if (change.loadError) return "";
  const { patch } = diffDsl(change.before, change.after);
  const fence = "`".repeat(Math.max(3, ...(patch.match(/`+/g) ?? []).map((run2) => run2.length + 1)));
  return [
    "<details><summary>Visual Diagram Diff</summary>",
    "",
    ...previews ? ["| Before | After |", "|---|---|", `| ${previewCell(f.before, change.status !== "added", "New file")} | ${previewCell(f.after, change.status !== "deleted", "Deleted")} |`, ""] : [],
    changeSummary(change),
    "",
    ...patch ? [`${fence}diff`, patch, fence, ""] : [],
    "</details>"
  ].join("\n");
}
var summaryBlock = (f) => f.change.loadError ? "" : `_Structural changes:_ ${changeSummary(f.change)} _(preview omitted to fit the comment size limit)_`;
var isRateLimited = (files) => files.some((f) => f.check.uncheckedKind === "rate-limit" || f.before.renderErrorKind === "rate-limit" || f.after.renderErrorKind === "rate-limit");
function header(input) {
  const { gate, files } = input;
  const out = [
    COMMENT_MARKER,
    "## AniMark architecture diff",
    "",
    "| Gate | Changed diagrams | Errors | Warnings |",
    "|---|---|---|---|",
    `| ${gate.gatePassed ? "\u2705 **Passed**" : "\u26D4 **Blocked**"}${gate.gatePassed && gate.uncheckedCount > 0 ? ` (\u26A0\uFE0F ${gate.uncheckedCount} not checked)` : ""} | ${files.length} | ${gate.errorCount} | ${gate.warningCount} |`
  ];
  if (gate.uncheckedCount > 0) {
    const ignored = gate.uncheckedIgnored > 0 ? ` ${gate.uncheckedIgnored} of them do not fail the gate because \`on_service_error: pass\` is set.` : "";
    out.push("", `> \u26A0\uFE0F **${gate.uncheckedCount} diagram(s) were not checked.**${ignored} Re-run the job once the service is reachable.`);
  }
  if (isRateLimited(files)) out.push("", `> \u23F1\uFE0F ${RATE_LIMIT_HINT}`);
  if (input.hiddenAnnotations) out.push("", `> \u2139\uFE0F ${input.hiddenAnnotations} more finding(s) are not shown as annotations because GitHub limits them per step. They are all listed in this report.`);
  if (input.truncated) out.push("", "> \u26A0\uFE0F This pull request changes more files than GitHub lists (3,000); some diagrams were not examined.");
  if (files.length === 0) out.push("", "No diagram files changed in this pull request.");
  if (input.previewsWritten && input.runUrl) out.push("", `Rendered SVG / PNG files can be uploaded as artifacts of [this run](${input.runUrl}).`);
  return out.join("\n");
}
function buildReport(input, budget = COMMENT_BUDGET) {
  const top = header(input);
  const heads = input.files.map((f) => sectionHead(f, Infinity));
  const visuals = input.files.map((f) => visualBlock(f, !input.previewsDisabled));
  const assemble = (h, v) => [top, ...h.map((head, i) => [head, v[i]].filter(Boolean).join("\n\n"))].join("\n\n");
  let body = assemble(heads, visuals);
  if (body.length <= budget) return body;
  let length = body.length;
  const largestFirst = visuals.map((v, i) => ({ i, size: v.length })).sort((a, b) => b.size - a.size);
  for (const { i } of largestFirst) {
    if (length <= budget) break;
    const file = input.files[i];
    const next = file ? summaryBlock(file) : "";
    const current = visuals[i] ?? "";
    if (next.length >= current.length) continue;
    visuals[i] = next;
    length -= current.length - next.length;
  }
  body = assemble(heads, visuals);
  if (body.length <= budget) return body;
  const none = input.files.map(() => "");
  body = assemble(heads, none);
  if (body.length <= budget) return body;
  for (const rows of [20, 5, 1]) {
    body = assemble(input.files.map((f) => sectionHead(f, rows)), none);
    if (body.length <= budget) return body;
  }
  const note = "_More files were omitted to fit the comment size limit; see the job annotations and summary._";
  let out = top;
  for (const f of input.files) {
    const section = sectionHead(f, 1);
    if (out.length + section.length + note.length + 4 > budget) break;
    out += `

${section}`;
  }
  return `${out}

${note}`.slice(0, budget);
}
async function publishComment(github, pull, body, options) {
  if (options.mode === "off") return "skipped";
  const marked = (await github.listComments(pull)).filter((c) => c.body?.startsWith(COMMENT_MARKER));
  let existing = marked.find((c) => c.user?.type === "Bot");
  if (!existing && marked.length) {
    const login = await github.getViewerLogin();
    existing = marked.find((c) => login !== void 0 && c.user?.login === login);
  }
  if (existing) {
    await github.updateComment(existing.id, body);
    return "updated";
  }
  if (options.mode === "changes_only" && !options.hasChanges) return "skipped";
  await github.createComment(pull, body);
  return "created";
}

// src/git-diff.ts
function parsePullRequestEvent(eventName, payload) {
  if (eventName !== "pull_request" && eventName !== "pull_request_target") return null;
  const pr = payload?.pull_request;
  if (!pr?.number || !pr.base?.sha || !pr.head?.sha) return null;
  return { number: pr.number, baseSha: pr.base.sha, headSha: pr.head.sha, ...typeof pr.changed_files === "number" ? { changedFiles: pr.changed_files } : {} };
}
function select(file, matches) {
  const now = matches(file.filename);
  const before = file.previous_filename !== void 0 && matches(file.previous_filename);
  if (file.status === "renamed" && file.previous_filename) {
    if (now) return { path: file.filename, previousPath: file.previous_filename, status: "renamed" };
    return before ? { path: file.previous_filename, status: "deleted" } : null;
  }
  if (!now || file.status === "unchanged") return null;
  if (file.status === "removed") return { path: file.filename, status: "deleted" };
  return { path: file.filename, status: file.status === "added" || file.status === "copied" ? "added" : "modified" };
}
async function collectDiagramChanges(github, pr, matches) {
  const files = await github.listPullFiles(pr.number);
  const truncated = pr.changedFiles !== void 0 && pr.changedFiles > files.length;
  const selected = files.map((f) => select(f, matches)).filter((s) => s !== null);
  if (selected.length === 0) return { changes: [], truncated };
  const baseSha = await github.getMergeBase(pr.baseSha, pr.headSha).catch(() => pr.baseSha);
  const changes = [];
  for (const s of selected) {
    const change = { ...s, before: "", after: "" };
    try {
      if (s.status !== "added") change.before = await github.getFileText(s.previousPath ?? s.path, baseSha);
      if (s.status !== "deleted") change.after = await github.getFileText(s.path, pr.headSha);
    } catch (e) {
      change.loadError = e instanceof Error ? e.message : String(e);
    }
    changes.push(change);
  }
  return { changes, truncated };
}

// src/github.ts
var GitHubError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.name = "GitHubError";
  }
};
var PER_PAGE = 100;
var MAX_PAGES = 30;
var GitHubClient = class {
  constructor(options) {
    this.options = options;
    this.base = `${(options.apiUrl || "https://api.github.com").replace(/\/+$/, "")}/repos/${options.repo}`;
  }
  async request(method, url, body, accept = "application/vnd.github+json") {
    for (let attempt = 1; ; attempt++) {
      let res;
      let failure = "";
      try {
        res = await this.options.fetch(url, {
          method,
          headers: {
            Accept: accept,
            Authorization: `Bearer ${this.options.token}`,
            "User-Agent": "animark-github-action",
            "X-GitHub-Api-Version": "2022-11-28",
            ...body === void 0 ? {} : { "Content-Type": "application/json" }
          },
          ...body === void 0 ? {} : { body: JSON.stringify(body) },
          signal: AbortSignal.timeout(3e4)
        });
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
      }
      if (res?.ok) return res;
      const retryable = method === "GET" && (!res || res.status === 429 || res.status >= 500);
      if (retryable && attempt < 3) {
        await this.options.sleep(1e3 * 2 ** (attempt - 1));
        continue;
      }
      throw new GitHubError(res?.status ?? 0, `GitHub API ${method} failed: ${res ? `HTTP ${res.status}` : failure}`);
    }
  }
  async paginate(url) {
    const all = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await this.request("GET", `${url}?per_page=${PER_PAGE}&page=${page}`);
      const items = await res.json();
      all.push(...items);
      if (items.length < PER_PAGE) break;
    }
    return all;
  }
  listPullFiles(pull) {
    return this.paginate(`${this.base}/pulls/${pull}/files`);
  }
  /** The commit the PR diff is computed against; the base branch tip may have moved past it. */
  async getMergeBase(baseSha, headSha) {
    const res = await this.request("GET", `${this.base}/compare/${baseSha}...${headSha}?per_page=1`);
    const data = await res.json();
    return data.merge_base_commit?.sha ?? baseSha;
  }
  async getFileText(path3, ref) {
    const encoded = path3.split("/").map(encodeURIComponent).join("/");
    const res = await this.request("GET", `${this.base}/contents/${encoded}?ref=${encodeURIComponent(ref)}`, void 0, "application/vnd.github.raw+json");
    return res.text();
  }
  listComments(issue) {
    return this.paginate(`${this.base}/issues/${issue}/comments`);
  }
  async createComment(issue, body) {
    await this.request("POST", `${this.base}/issues/${issue}/comments`, { body });
  }
  async updateComment(id, body) {
    await this.request("PATCH", `${this.base}/issues/comments/${id}`, { body });
  }
  /** Login behind a personal access token; installation tokens (github.token) cannot call /user. */
  async getViewerLogin() {
    try {
      const res = await this.request("GET", `${this.base.replace(/\/repos\/.*$/, "")}/user`);
      return (await res.json()).login;
    } catch {
      return void 0;
    }
  }
};

// src/glob.ts
function splitPatterns(spec) {
  const out = [];
  let depth = 0;
  let current = "";
  for (const ch of spec) {
    if (ch === "{") depth++;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    if (ch === "\n" || ch === "," && depth === 0) {
      out.push(current);
      current = "";
    } else current += ch;
  }
  out.push(current);
  return out.map((p) => p.trim()).filter(Boolean);
}
function globToRegExp(glob) {
  let re = "";
  let depth = 0;
  const g = glob.replace(/^\.?\//, "");
  for (let i = 0; i < g.length; i++) {
    const ch = g.charAt(i);
    if (ch === "*") {
      if (g.charAt(i + 1) === "*") {
        const slash = g.charAt(i + 2) === "/";
        re += slash ? "(?:.*/)?" : ".*";
        i += slash ? 2 : 1;
      } else re += "[^/]*";
    } else if (ch === "?") re += "[^/]";
    else if (ch === "{") {
      depth++;
      re += "(?:";
    } else if (ch === "}" && depth > 0) {
      depth--;
      re += ")";
    } else if (ch === "," && depth > 0) re += "|";
    else re += ch.replace(/[.+^$()|[\]{}]/, "\\$&");
  }
  return new RegExp(`^${re}$`);
}
function createFileMatcher(spec) {
  const rules = splitPatterns(spec).map((p) => ({ include: !p.startsWith("!"), re: globToRegExp(p.replace(/^!/, "")) }));
  return (file) => rules.reduce((matched, r) => r.re.test(file) ? r.include : matched, false);
}

// src/inputs.ts
var DEFAULT_API_URL = "https://www.animark.org/api/mcp";
var DEFAULT_FILES = "**/*.animark,**/*.amk";
function choice(name, value, allowed, fallback) {
  if (!value) return fallback;
  const found = allowed.find((a) => a.toLowerCase() === value.toLowerCase());
  if (!found) throw new Error(`Invalid input ${name}: expected one of ${allowed.join(" | ")}`);
  return found;
}
function readInputs(io2) {
  const apiKey = getInput(io2, "api_key");
  const locale = choice("locale", getInput(io2, "locale"), ["en", "zh-CN"], "");
  return {
    githubToken: getInput(io2, "github_token"),
    apiUrl: getInput(io2, "api_url") || DEFAULT_API_URL,
    ...apiKey ? { apiKey } : {},
    files: getInput(io2, "files") || DEFAULT_FILES,
    failOn: choice("fail_on", getInput(io2, "fail_on"), ["error", "warning", "none"], "error"),
    commentMode: choice("comment_mode", getInput(io2, "comment_mode"), ["always", "changes_only", "off"], "always"),
    theme: choice("theme", getInput(io2, "theme"), ["light", "dark"], "light"),
    style: choice("style", getInput(io2, "style"), ["true", "false"], "false") === "true",
    previews: choice("previews", getInput(io2, "previews"), ["true", "false"], "true") === "true",
    ...locale ? { locale } : {},
    onServiceError: choice("on_service_error", getInput(io2, "on_service_error"), ["fail", "pass"], "fail")
  };
}

// src/linter.ts
var STYLE_UNSUPPORTED_MESSAGE = "Style checks were skipped: the backend does not support them (they need AniMark MCP 2.1.0 or a newer backend). Other checks ran.";
var SERVICE_KINDS = ["timeout", "network", "rate-limit", "quota", "server", "bad-response", "style-unsupported"];
var isServiceFailure = (kind) => kind !== void 0 && SERVICE_KINDS.includes(kind);
var LINTABLE = /* @__PURE__ */ new Set(["architecture", "component", "deployment", "flowchart"]);
var isLintable = (diagramType) => {
  if (!diagramType) return true;
  const t = diagramType.toLowerCase();
  return LINTABLE.has(t) || t.startsWith("c4");
};
var fromIssue = (i, severity) => {
  const sev = severity === "error" ? "error" : i.severity ?? "warning";
  return {
    ruleId: i.code ?? (sev === "error" ? "DSL_ERROR" : "DSL_WARNING"),
    severity: sev,
    message: i.message,
    ...i.line ? { line: i.line } : {},
    ...i.fix ? { remediation: i.fix } : {},
    ...i.docs ? { docs: i.docs } : {}
  };
};
async function checkDiagram(client, change, options = {}) {
  const result = { diagnostics: [], suppressedCount: 0 };
  if (change.loadError) return { ...result, unchecked: change.loadError };
  if (change.status === "deleted") return result;
  try {
    const styleSupported = options.style ? (await client.capabilities()).style : false;
    const v = await client.validate(change.after, styleSupported);
    if (v.diagramType) result.diagramType = v.diagramType;
    result.diagnostics.push(...v.errors.map((e) => fromIssue(e, "error")), ...v.warnings.map((w) => fromIssue(w, "warning")));
    if (!v.valid) {
      result.invalid = true;
      if (v.errors.length === 0) result.diagnostics.push({ ruleId: "DSL_ERROR", severity: "error", message: "The diagram is not valid." });
      return result;
    }
    if (options.style && !styleSupported) {
      result.unchecked = STYLE_UNSUPPORTED_MESSAGE;
      result.uncheckedKind = "style-unsupported";
    }
    if (!isLintable(v.diagramType)) return result;
    const lint = await client.lint(change.after);
    result.suppressedCount = lint.suppressedCount;
    result.diagnostics.push(
      ...lint.diagnostics.map((d) => ({
        ruleId: d.ruleId,
        severity: d.severity,
        message: d.message,
        ...d.line ? { line: d.line } : {},
        ...d.remediation ? { remediation: d.remediation } : {}
      })),
      ...lint.notices.filter((n) => n.code === "INPUT_TOO_LARGE").map((n) => ({ ruleId: n.code, severity: "warning", message: n.message }))
    );
  } catch (e) {
    if (!(e instanceof McpError)) throw e;
    if (e.kind === "too-large") result.diagnostics.push({ ruleId: "DSL_TOO_LARGE", severity: "error", message: e.message });
    else {
      result.unchecked = e.message;
      result.uncheckedKind = e.kind;
    }
  }
  return result;
}
var LEVEL = { error: "error", warning: "warning", info: "notice" };
var ANNOTATION_LIMIT = 10;
function collectAnnotations(file, result) {
  const out = result.diagnostics.map((d) => ({ level: LEVEL[d.severity], message: `[${d.ruleId}] ${d.message}`, file, line: d.line ?? 1 }));
  if (result.unchecked) out.push({ level: "warning", message: `[ANIMARK_UNCHECKED] This diagram was not checked: ${result.unchecked}`, file, line: 1 });
  return out;
}
function planAnnotations(all, reserve) {
  const by = (level) => all.filter((a) => a.level === level);
  const [errors, warnings, notices] = [by("error"), by("warning"), by("notice")];
  const errorCap = ANNOTATION_LIMIT - reserve.error;
  const hiddenWith = (warningCap2) => Math.max(0, errors.length - errorCap) + Math.max(0, warnings.length - warningCap2) + Math.max(0, notices.length - ANNOTATION_LIMIT);
  let warningCap = ANNOTATION_LIMIT - reserve.warning;
  if (hiddenWith(warningCap) > 0) warningCap -= 1;
  const hidden = hiddenWith(warningCap);
  const emit = [...errors.slice(0, errorCap), ...warnings.slice(0, Math.max(0, warningCap)), ...notices.slice(0, ANNOTATION_LIMIT)];
  if (hidden > 0) {
    emit.push({
      level: "warning",
      message: `AniMark: ${hidden} more finding(s) not shown as annotations (GitHub shows at most 10 errors and 10 warnings per step); see the pull request comment or job summary.`
    });
  }
  return { emit, hidden };
}
function emitAnnotations(io2, planned) {
  for (const a of planned) annotate(io2, a.level, a.message, { ...a.file ? { file: a.file } : {}, ...a.line ? { line: a.line } : {} });
}
function evaluateGate(results, failOn, incomplete = false, onServiceError = "fail") {
  const all = results.flatMap((r) => r.diagnostics);
  const errorCount = all.filter((d) => d.severity === "error").length;
  const warningCount = all.filter((d) => d.severity === "warning").length;
  const infoCount = all.filter((d) => d.severity === "info").length;
  const unchecked = results.filter((r) => r.unchecked);
  const uncheckedIgnored = onServiceError === "pass" ? unchecked.filter((r) => isServiceFailure(r.uncheckedKind)).length : 0;
  const blocked = errorCount > 0 || failOn === "warning" && warningCount > 0 || unchecked.length - uncheckedIgnored > 0 || incomplete;
  return { errorCount, warningCount, infoCount, uncheckedCount: unchecked.length, uncheckedIgnored, gatePassed: failOn === "none" || !blocked };
}

// src/previews.ts
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
function previewBaseName(file) {
  const slug = file.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "").slice(-80);
  return `${slug}-${createHash("sha256").update(file).digest("hex").slice(0, 8)}`;
}
function writePreview(dir, file, side, render) {
  if (!render.svg) return false;
  mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `${previewBaseName(file)}.${side}`);
  writeFileSync(`${base}.svg`, render.svg, "utf8");
  if (render.png) writeFileSync(`${base}.png`, Buffer.from(render.png, "base64"));
  return true;
}

// src/main.ts
var SUMMARY_BUDGET = 9e5;
function setOutputs(io2, o) {
  setOutput(io2, "changed_diagrams_count", String(o.changed));
  setOutput(io2, "error_count", String(o.errors));
  setOutput(io2, "warning_count", String(o.warnings));
  setOutput(io2, "info_count", String(o.infos));
  setOutput(io2, "unchecked_count", String(o.unchecked));
  setOutput(io2, "gate_passed", String(o.passed));
  setOutput(io2, "preview_dir", o.previewDir);
}
async function renderSide(client, dsl, theme, locale) {
  try {
    return { render: await client.render(dsl, theme, locale) };
  } catch (e) {
    if (!(e instanceof McpError)) throw e;
    return { renderError: e.message, renderErrorKind: e.kind };
  }
}
async function run({ io: io2, fetch: fetchImpl, sleep }) {
  const inputs = readInputs(io2);
  if (inputs.apiKey) mask(io2, inputs.apiKey);
  const eventPath = io2.env.GITHUB_EVENT_PATH;
  const pr = parsePullRequestEvent(io2.env.GITHUB_EVENT_NAME, eventPath ? JSON.parse(readFileSync(eventPath, "utf8")) : null);
  if (!pr) {
    annotate(io2, "notice", "AniMark only checks pull_request and pull_request_target events; nothing to do.");
    setOutputs(io2, { changed: 0, errors: 0, warnings: 0, infos: 0, unchecked: 0, passed: true, previewDir: "" });
    return 0;
  }
  const repo = io2.env.GITHUB_REPOSITORY;
  if (!inputs.githubToken || !repo) throw new Error("github_token and GITHUB_REPOSITORY are required.");
  const github = new GitHubClient({ token: inputs.githubToken, repo, apiUrl: io2.env.GITHUB_API_URL, fetch: fetchImpl, sleep });
  const client = new McpClient({ apiUrl: inputs.apiUrl, apiKey: inputs.apiKey, fetch: fetchImpl, sleep });
  const { changes, truncated } = await collectDiagramChanges(github, pr, createFileMatcher(inputs.files));
  info(io2, `${changes.length} diagram file(s) changed.`);
  const previewDir = path2.join(io2.env.RUNNER_TEMP || mkdtempSync(path2.join(tmpdir(), "animark-")), "animark-previews");
  let previewsWritten = false;
  const files = [];
  for (const change of changes) {
    const check = await checkDiagram(client, change, { style: inputs.style });
    const report = { change, check, before: {}, after: {} };
    const sides = inputs.previews ? renderableSides(change, check) : [];
    for (const side of sides) {
      const twin = side === "after" && sides.includes("before") && change.before === change.after;
      report[side] = twin ? report.before : await renderSide(client, change[side], inputs.theme, inputs.locale);
      const render = report[side].render;
      if (render && writePreview(previewDir, change.path, side, render)) previewsWritten = true;
    }
    files.push(report);
  }
  if (client.localeIgnored) info(io2, "The backend does not support `locale`; previews use its default language.");
  const gate = evaluateGate(files.map((f) => f.check), inputs.failOn, truncated, inputs.onServiceError);
  const plan = planAnnotations(files.flatMap((f) => collectAnnotations(f.change.path, f.check)), { error: gate.gatePassed ? 0 : 1, warning: 1 });
  setOutputs(io2, {
    changed: changes.length,
    errors: gate.errorCount,
    warnings: gate.warningCount,
    infos: gate.infoCount,
    unchecked: gate.uncheckedCount,
    passed: gate.gatePassed,
    previewDir: previewsWritten ? previewDir : ""
  });
  const runUrl = io2.env.GITHUB_SERVER_URL && io2.env.GITHUB_RUN_ID ? `${io2.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${io2.env.GITHUB_RUN_ID}` : void 0;
  const reportInput = { files, gate, previewsWritten, truncated, previewsDisabled: !inputs.previews, hiddenAnnotations: plan.hidden, ...runUrl ? { runUrl } : {} };
  writeJobSummary(io2, buildReport(reportInput, SUMMARY_BUDGET));
  emitAnnotations(io2, plan.emit);
  try {
    const outcome = await publishComment(github, pr.number, redact(buildReport(reportInput)), { mode: inputs.commentMode, hasChanges: changes.length > 0 });
    info(io2, `Pull request comment: ${outcome}.`);
  } catch (e) {
    if (!(e instanceof GitHubError)) throw e;
    annotate(io2, "warning", `Could not write the pull request comment (${e.message}). Grant "pull-requests: write"; the report is in the job summary.`);
  }
  if (gate.gatePassed) return 0;
  annotate(io2, "error", `AniMark gate failed (fail_on: ${inputs.failOn}): ${gate.errorCount} error(s), ${gate.warningCount} warning(s), ${gate.uncheckedCount} unchecked diagram(s).`);
  return 1;
}
function renderableSides(change, check) {
  if (change.loadError || check.unchecked !== void 0 && check.uncheckedKind !== "style-unsupported") return [];
  const sides = [];
  if (change.status !== "added") sides.push("before");
  if (change.status !== "deleted" && !check.invalid) sides.push("after");
  return sides;
}

// src/index.ts
var io = { env: process.env, write: (line) => process.stdout.write(`${line}
`) };
run({ io, fetch: globalThis.fetch, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }).then(
  (code2) => {
    process.exitCode = code2;
  },
  (e) => {
    annotate(io, "error", `AniMark action failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
);
