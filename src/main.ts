import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { annotate, info, mask, redact, setOutput, writeJobSummary, type ActionsIo } from "./actions-io";
import { buildReport, publishComment, type FileReport, type Side } from "./comment";
import { collectDiagramChanges, parsePullRequestEvent, type DiagramChange } from "./git-diff";
import { GitHubClient, GitHubError } from "./github";
import { createFileMatcher } from "./glob";
import { readInputs, type Locale, type Theme } from "./inputs";
import { checkDiagram, collectAnnotations, emitAnnotations, evaluateGate, planAnnotations, type CheckResult } from "./linter";
import { McpClient, McpError } from "./mcp-client";
import { writePreview } from "./previews";

export interface Deps {
  io: ActionsIo;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
}

/** Job summaries are capped at 1 MiB. */
const SUMMARY_BUDGET = 900_000;

function setOutputs(io: ActionsIo, o: { changed: number; errors: number; warnings: number; infos: number; unchecked: number; passed: boolean; previewDir: string }): void {
  setOutput(io, "changed_diagrams_count", String(o.changed));
  setOutput(io, "error_count", String(o.errors));
  setOutput(io, "warning_count", String(o.warnings));
  setOutput(io, "info_count", String(o.infos));
  setOutput(io, "unchecked_count", String(o.unchecked));
  setOutput(io, "gate_passed", String(o.passed));
  setOutput(io, "preview_dir", o.previewDir);
}

async function renderSide(client: McpClient, dsl: string, theme: Theme, locale?: Locale): Promise<Side> {
  try {
    return { render: await client.render(dsl, theme, locale) };
  } catch (e) {
    // Previews are optional: a failure here never changes the gate.
    if (!(e instanceof McpError)) throw e;
    return { renderError: e.message, renderErrorKind: e.kind };
  }
}

/** Returns the process exit code. */
export async function run({ io, fetch: fetchImpl, sleep }: Deps): Promise<number> {
  const inputs = readInputs(io);
  if (inputs.apiKey) mask(io, inputs.apiKey);

  const eventPath = io.env.GITHUB_EVENT_PATH;
  const pr = parsePullRequestEvent(io.env.GITHUB_EVENT_NAME, eventPath ? JSON.parse(readFileSync(eventPath, "utf8")) : null);
  if (!pr) {
    annotate(io, "notice", "Animark only checks pull_request and pull_request_target events; nothing to do.");
    setOutputs(io, { changed: 0, errors: 0, warnings: 0, infos: 0, unchecked: 0, passed: true, previewDir: "" });
    return 0;
  }
  const repo = io.env.GITHUB_REPOSITORY;
  if (!inputs.githubToken || !repo) throw new Error("github_token and GITHUB_REPOSITORY are required.");

  const github = new GitHubClient({ token: inputs.githubToken, repo, apiUrl: io.env.GITHUB_API_URL, fetch: fetchImpl, sleep });
  const client = new McpClient({ apiUrl: inputs.apiUrl, apiKey: inputs.apiKey, fetch: fetchImpl, sleep });
  const { changes, truncated } = await collectDiagramChanges(github, pr, createFileMatcher(inputs.files));
  info(io, `${changes.length} diagram file(s) changed.`);

  const previewDir = path.join(io.env.RUNNER_TEMP || mkdtempSync(path.join(tmpdir(), "animark-")), "animark-previews");
  let previewsWritten = false;
  const files: FileReport[] = [];
  for (const change of changes) {
    const check = await checkDiagram(client, change, { style: inputs.style });
    const report: FileReport = { change, check, before: {}, after: {} };
    // previews: false spends no render requests at all.
    const sides = inputs.previews ? renderableSides(change, check) : [];
    for (const side of sides) {
      // A rename without edits has one picture, not two.
      const twin = side === "after" && sides.includes("before") && change.before === change.after;
      report[side] = twin ? report.before : await renderSide(client, change[side], inputs.theme, inputs.locale);
      const render = report[side].render;
      if (render && writePreview(previewDir, change.path, side, render)) previewsWritten = true;
    }
    files.push(report);
  }
  if (client.localeIgnored) info(io, "The backend does not support `locale`; previews use its default language.");

  const gate = evaluateGate(files.map((f) => f.check), inputs.failOn, truncated, inputs.onServiceError);
  // Reserve one error slot for the verdict below and one warning slot for a failed comment.
  const plan = planAnnotations(files.flatMap((f) => collectAnnotations(f.change.path, f.check)), { error: gate.gatePassed ? 0 : 1, warning: 1 });
  setOutputs(io, {
    changed: changes.length,
    errors: gate.errorCount,
    warnings: gate.warningCount,
    infos: gate.infoCount,
    unchecked: gate.uncheckedCount,
    passed: gate.gatePassed,
    previewDir: previewsWritten ? previewDir : "",
  });

  const runUrl = io.env.GITHUB_SERVER_URL && io.env.GITHUB_RUN_ID ? `${io.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${io.env.GITHUB_RUN_ID}` : undefined;
  const reportInput = { files, gate, previewsWritten, truncated, previewsDisabled: !inputs.previews, hiddenAnnotations: plan.hidden, ...(runUrl ? { runUrl } : {}) };
  writeJobSummary(io, buildReport(reportInput, SUMMARY_BUDGET));
  emitAnnotations(io, plan.emit);
  try {
    const outcome = await publishComment(github, pr.number, redact(buildReport(reportInput)), { mode: inputs.commentMode, hasChanges: changes.length > 0 });
    info(io, `Pull request comment: ${outcome}.`);
  } catch (e) {
    if (!(e instanceof GitHubError)) throw e;
    // Fork pull requests get a read-only token; the gate and job summary still apply.
    annotate(io, "warning", `Could not write the pull request comment (${e.message}). Grant "pull-requests: write"; the report is in the job summary.`);
  }

  if (gate.gatePassed) return 0;
  annotate(io, "error", `Animark gate failed (fail_on: ${inputs.failOn}): ${gate.errorCount} error(s), ${gate.warningCount} warning(s), ${gate.uncheckedCount} unchecked diagram(s).`);
  return 1;
}

/** Skip renders that cannot succeed, to stay within the service rate limit. */
function renderableSides(change: DiagramChange, check: CheckResult): ("before" | "after")[] {
  // A style-only gap leaves the diagram itself checked and renderable.
  if (change.loadError || (check.unchecked !== undefined && check.uncheckedKind !== "style-unsupported")) return [];
  const sides: ("before" | "after")[] = [];
  if (change.status !== "added") sides.push("before");
  if (change.status !== "deleted" && !check.invalid) sides.push("after");
  return sides;
}
