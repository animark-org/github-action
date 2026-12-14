// Lint gate: validate + architecture lint of head revisions, inline annotations and the verdict.
import { annotate, type ActionsIo, type AnnotationLevel } from "./actions-io";
import type { FailOn } from "./inputs";
import { McpError, type DslIssue, type McpClient } from "./mcp-client";
import type { DiagramChange } from "./git-diff";

export type Severity = "error" | "warning" | "info";

export interface Diagnostic {
  ruleId: string;
  severity: Severity;
  message: string;
  line?: number;
  remediation?: string;
}

export interface CheckResult {
  diagramType?: string;
  diagnostics: Diagnostic[];
  suppressedCount: number;
  /** The server rejected the diagram, so it cannot be rendered either. */
  invalid?: boolean;
  /** Why the head revision could not be (fully) checked. */
  unchecked?: string;
}

export interface GateSummary {
  errorCount: number;
  warningCount: number;
  uncheckedCount: number;
  gatePassed: boolean;
}

const fromIssue = (i: DslIssue, severity: Severity): Diagnostic => ({
  ruleId: i.code ?? (severity === "error" ? "DSL_ERROR" : "DSL_WARNING"),
  severity,
  message: i.message,
  ...(i.line ? { line: i.line } : {}),
});

export async function checkDiagram(client: Pick<McpClient, "validate" | "lint">, change: DiagramChange): Promise<CheckResult> {
  const result: CheckResult = { diagnostics: [], suppressedCount: 0 };
  if (change.loadError) return { ...result, unchecked: change.loadError };
  if (change.status === "deleted") return result;
  try {
    const v = await client.validate(change.after);
    if (v.diagramType) result.diagramType = v.diagramType;
    result.diagnostics.push(...v.errors.map((e) => fromIssue(e, "error")), ...v.warnings.map((w) => fromIssue(w, "warning")));
    if (!v.valid) {
      result.invalid = true;
      if (v.errors.length === 0) result.diagnostics.push({ ruleId: "DSL_ERROR", severity: "error", message: "The diagram is not valid." });
      return result;
    }
    const lint = await client.lint(change.after);
    result.suppressedCount = lint.suppressedCount;
    result.diagnostics.push(
      ...lint.diagnostics.map((d) => ({
        ruleId: d.ruleId,
        severity: d.severity,
        message: d.message,
        ...(d.line ? { line: d.line } : {}),
        ...(d.remediation ? { remediation: d.remediation } : {}),
      })),
      // A lint the server skipped for size must be visible, not read as clean.
      ...lint.notices.filter((n) => n.code === "INPUT_TOO_LARGE").map((n) => ({ ruleId: n.code, severity: "warning" as const, message: n.message })),
    );
  } catch (e) {
    if (!(e instanceof McpError)) throw e;
    // An oversized diagram is a property of the file, not an outage.
    if (e.kind === "too-large") result.diagnostics.push({ ruleId: "DSL_TOO_LARGE", severity: "error", message: e.message });
    else result.unchecked = e.message;
  }
  return result;
}

const LEVEL: Record<Severity, AnnotationLevel> = { error: "error", warning: "warning", info: "notice" };

export function emitAnnotations(io: ActionsIo, file: string, result: CheckResult): void {
  for (const d of result.diagnostics) {
    annotate(io, LEVEL[d.severity], `[${d.ruleId}] ${d.message}`, { file, line: d.line ?? 1 });
  }
  if (result.unchecked) annotate(io, "warning", `[ANIMARK_UNCHECKED] This diagram was not checked: ${result.unchecked}`, { file, line: 1 });
}

/** Fails closed: with a gate enabled, a diagram that could not be checked does not pass. */
export function evaluateGate(results: readonly CheckResult[], failOn: FailOn, incomplete = false): GateSummary {
  const all = results.flatMap((r) => r.diagnostics);
  const errorCount = all.filter((d) => d.severity === "error").length;
  const warningCount = all.filter((d) => d.severity === "warning").length;
  const uncheckedCount = results.filter((r) => r.unchecked).length;
  const blocked = errorCount > 0 || (failOn === "warning" && warningCount > 0) || uncheckedCount > 0 || incomplete;
  return { errorCount, warningCount, uncheckedCount, gatePassed: failOn === "none" || !blocked };
}
