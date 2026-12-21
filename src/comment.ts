// Markdown report and the sticky pull request comment.
// GitHub strips inline <svg> and data: image URIs from comments, so the visual comparison links to
// rendered Studio previews and shows the source diff; SVG / PNG files are written for artifact upload.
import { diffDsl } from "./dsl-diff";
import type { DiagramChange } from "./git-diff";
import type { GitHubClient } from "./github";
import type { CommentMode } from "./inputs";
import type { CheckResult, Diagnostic, GateSummary } from "./linter";
import { RATE_LIMIT_HINT, type RenderResult } from "./mcp-client";

export const COMMENT_MARKER = "<!-- animark-pr-diagram-diff -->";
/** GitHub rejects comment bodies above 65,536 characters. */
export const COMMENT_BUDGET = 58_000;

export interface Side {
  render?: RenderResult;
  /** Why there is no preview. */
  renderError?: string;
  renderErrorKind?: string;
}

export interface FileReport {
  change: DiagramChange;
  check: CheckResult;
  before: Side;
  after: Side;
}

export interface ReportInput {
  files: FileReport[];
  gate: GateSummary;
  runUrl?: string;
  previewsWritten?: boolean;
  truncated?: boolean;
  /** Findings that did not fit the annotation limit and are only listed here. */
  hiddenAnnotations?: number;
  /** `previews: false`: no render was requested, so the table has no Before / After row. */
  previewsDisabled?: boolean;
}

/** Text from the pull request: no HTML, table breaks, links or @mentions. */
const esc = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r?\n/g, " ")
    .replace(/[\\`*_[\]|~]/g, "\\$&")
    .replace(/@/g, "@​");

const SAFE_URL = /^https:\/\/[^\s()<>|]+$/;

/** The fix text, then a link to the rule page when the server gave a safe one. */
function fixCell(d: Diagnostic): string {
  const parts: string[] = [];
  if (d.remediation) parts.push(esc(d.remediation));
  if (d.docs && SAFE_URL.test(d.docs)) parts.push(`[docs](${d.docs})`);
  return parts.length ? parts.join(" ") : "—";
}

const code = (s: string): string => `<code>${esc(s)}</code>`;
const STATUS = { added: "Added", modified: "Modified", deleted: "Deleted", renamed: "Renamed" } as const;
const ICON = { error: "🔴 error", warning: "🟡 warning", info: "🔵 info" } as const;
const ORDER = { error: 0, warning: 1, info: 2 } as const;

function diagnosticsTable(diagnostics: readonly Diagnostic[], limit: number): string {
  if (diagnostics.length === 0) return "";
  const sorted = [...diagnostics].sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || (a.line ?? 0) - (b.line ?? 0));
  const rows = sorted
    .slice(0, limit)
    .map((d) => `| ${d.ruleId.replace(/[^A-Za-z0-9_.-]/g, "")} | ${ICON[d.severity]} | ${d.line ?? "—"} | ${esc(d.message)} | ${fixCell(d)} |`);
  const omitted = sorted.length - rows.length;
  return [
    "| Rule | Severity | Line | Problem | Suggested fix |",
    "|---|---|---|---|---|",
    ...rows,
    ...(omitted > 0 ? ["", `_${omitted} more diagnostics omitted here; see the job annotations and summary._`] : []),
  ].join("\n");
}

function sectionHead(f: FileReport, rowLimit: number): string {
  const { change, check } = f;
  const type = check.diagramType ?? f.after.render?.diagramType ?? f.before.render?.diagramType;
  const renamed = change.previousPath ? ` (from ${code(change.previousPath)})` : "";
  const out = [`### ${code(change.path)}`, `**${STATUS[change.status]}**${renamed}${type ? ` · ${esc(type)}` : ""}`];
  if (check.unchecked) out.push(`> ⚠️ Not checked: ${esc(check.unchecked)}`);
  if (check.suppressedCount > 0) out.push(`_${check.suppressedCount} diagnostic(s) suppressed by \`arch-lint-disable\` comments._`);
  const table = diagnosticsTable(check.diagnostics, rowLimit);
  if (table) out.push(table);
  else if (!check.unchecked && change.status !== "deleted") out.push("✅ No problems found.");
  return out.join("\n\n");
}

function previewCell(side: Side, exists: boolean, absent: string): string {
  if (!exists) return `_${absent}_`;
  const r = side.render;
  if (!r?.valid) return `_Preview unavailable${side.renderError ? `: ${esc(side.renderError)}` : ""}_`;
  const size = r.width && r.height ? ` (${r.width}×${r.height})` : "";
  return r.studioUrl ? `[Open animated preview](${r.studioUrl})${size}` : `Rendered${size}; too large for a preview link`;
}

export function changeSummary(change: DiagramChange): string {
  const d = diffDsl(change.before, change.after);
  return `+${d.added} / −${d.removed} lines (${d.beforeLines} → ${d.afterLines}), connections +${d.connectionsAdded} / −${d.connectionsRemoved}`;
}

function visualBlock(f: FileReport, previews = true): string {
  const { change } = f;
  if (change.loadError) return "";
  const { patch } = diffDsl(change.before, change.after);
  // The fence must be longer than any backtick run inside the diagram.
  const fence = "`".repeat(Math.max(3, ...(patch.match(/`+/g) ?? []).map((run) => run.length + 1)));
  return [
    "<details><summary>Visual Diagram Diff</summary>",
    "",
    ...(previews
      ? ["| Before | After |", "|---|---|", `| ${previewCell(f.before, change.status !== "added", "New file")} | ${previewCell(f.after, change.status !== "deleted", "Deleted")} |`, ""]
      : []),
    changeSummary(change),
    "",
    ...(patch ? [`${fence}diff`, patch, fence, ""] : []),
    "</details>",
  ].join("\n");
}

const summaryBlock = (f: FileReport): string => (f.change.loadError ? "" : `_Structural changes:_ ${changeSummary(f.change)} _(preview omitted to fit the comment size limit)_`);

const isRateLimited = (files: readonly FileReport[]): boolean =>
  files.some((f) => f.check.uncheckedKind === "rate-limit" || f.before.renderErrorKind === "rate-limit" || f.after.renderErrorKind === "rate-limit");

function header(input: ReportInput): string {
  const { gate, files } = input;
  const out = [
    COMMENT_MARKER,
    "## Animark architecture diff",
    "",
    "| Gate | Changed diagrams | Errors | Warnings |",
    "|---|---|---|---|",
    `| ${gate.gatePassed ? "✅ **Passed**" : "⛔ **Blocked**"}${gate.gatePassed && gate.uncheckedCount > 0 ? ` (⚠️ ${gate.uncheckedCount} not checked)` : ""} | ${files.length} | ${gate.errorCount} | ${gate.warningCount} |`,
  ];
  if (gate.uncheckedCount > 0) {
    const ignored = gate.uncheckedIgnored > 0 ? ` ${gate.uncheckedIgnored} of them do not fail the gate because \`on_service_error: pass\` is set.` : "";
    out.push("", `> ⚠️ **${gate.uncheckedCount} diagram(s) were not checked.**${ignored} Re-run the job once the service is reachable.`);
  }
  if (isRateLimited(files)) out.push("", `> ⏱️ ${RATE_LIMIT_HINT}`);
  if (input.hiddenAnnotations) out.push("", `> ℹ️ ${input.hiddenAnnotations} more finding(s) are not shown as annotations because GitHub limits them per step. They are all listed in this report.`);
  if (input.truncated) out.push("", "> ⚠️ This pull request changes more files than GitHub lists (3,000); some diagrams were not examined.");
  if (files.length === 0) out.push("", "No diagram files changed in this pull request.");
  if (input.previewsWritten && input.runUrl) out.push("", `Rendered SVG / PNG files can be uploaded as artifacts of [this run](${input.runUrl}).`);
  return out.join("\n");
}

/**
 * Keeps every diagnostic table while possible: first the largest visual blocks become text summaries,
 * then all of them go, and only then are table rows and whole files cut.
 */
export function buildReport(input: ReportInput, budget: number = COMMENT_BUDGET): string {
  const top = header(input);
  const heads = input.files.map((f) => sectionHead(f, Infinity));
  const visuals = input.files.map((f) => visualBlock(f, !input.previewsDisabled));
  const assemble = (h: string[], v: string[]): string => [top, ...h.map((head, i) => [head, v[i]].filter(Boolean).join("\n\n"))].join("\n\n");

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
    out += `\n\n${section}`;
  }
  return `${out}\n\n${note}`.slice(0, budget);
}

export type CommentOutcome = "created" | "updated" | "skipped";

export async function publishComment(
  github: Pick<GitHubClient, "listComments" | "createComment" | "updateComment" | "getViewerLogin">,
  pull: number,
  body: string,
  options: { mode: CommentMode; hasChanges: boolean },
): Promise<CommentOutcome> {
  if (options.mode === "off") return "skipped";
  const marked = (await github.listComments(pull)).filter((c) => c.body?.startsWith(COMMENT_MARKER));
  // Never overwrite a person's comment that merely copies the marker.
  let existing = marked.find((c) => c.user?.type === "Bot");
  if (!existing && marked.length) {
    const login = await github.getViewerLogin();
    existing = marked.find((c) => login !== undefined && c.user?.login === login);
  }
  if (existing) {
    // Also in changes_only mode: a report about changes that were since reverted would be stale.
    await github.updateComment(existing.id, body);
    return "updated";
  }
  if (options.mode === "changes_only" && !options.hasChanges) return "skipped";
  await github.createComment(pull, body);
  return "created";
}
