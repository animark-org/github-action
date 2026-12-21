// Lint gate: validate + architecture lint of head revisions, inline annotations and the verdict.
import { annotate, type ActionsIo, type AnnotationLevel } from "./actions-io";
import type { FailOn, OnServiceError } from "./inputs";
import { McpError, type DslIssue, type McpClient, type McpErrorKind } from "./mcp-client";
import type { DiagramChange } from "./git-diff";

export type Severity = "error" | "warning" | "info";

export interface Diagnostic {
  ruleId: string;
  severity: Severity;
  message: string;
  line?: number;
  remediation?: string;
  /** Rule description page (style rules). */
  docs?: string;
}

/** A check that ran only partly: the style rules were requested but the backend cannot run them. */
export type UncheckedKind = McpErrorKind | "style-unsupported";

export const STYLE_UNSUPPORTED_MESSAGE = "Style checks were skipped: the backend does not support them (they need Animark MCP 2.1.0 or a newer backend). Other checks ran.";

/** The service, not the diagram, was the reason. Configuration, plan and download problems stay failures. */
const SERVICE_KINDS: readonly UncheckedKind[] = ["timeout", "network", "rate-limit", "quota", "server", "bad-response", "style-unsupported"];
export const isServiceFailure = (kind: UncheckedKind | undefined): boolean => kind !== undefined && SERVICE_KINDS.includes(kind);

/** Diagram types `lint_architecture` supports; asking for any other type only spends a request. */
const LINTABLE = new Set(["architecture", "component", "deployment", "flowchart"]);
export const isLintable = (diagramType: string | undefined): boolean => {
  if (!diagramType) return true; // unknown: let the server decide
  const t = diagramType.toLowerCase();
  return LINTABLE.has(t) || t.startsWith("c4");
};

export interface CheckResult {
  diagramType?: string;
  diagnostics: Diagnostic[];
  suppressedCount: number;
  /** The server rejected the diagram, so it cannot be rendered either. */
  invalid?: boolean;
  /** Why the head revision could not be (fully) checked. */
  unchecked?: string;
  uncheckedKind?: UncheckedKind;
}

export interface GateSummary {
  errorCount: number;
  warningCount: number;
  infoCount: number;
  /** Every diagram that was not (fully) checked. */
  uncheckedCount: number;
  /** How many of those did not block the gate because of `on_service_error: pass`. */
  uncheckedIgnored: number;
  gatePassed: boolean;
}

/** Warnings keep the severity the server gave them (style rules report `info`); the engine's own carry none. */
const fromIssue = (i: DslIssue, severity: Severity): Diagnostic => {
  const sev = severity === "error" ? "error" : (i.severity ?? "warning");
  return {
    ruleId: i.code ?? (sev === "error" ? "DSL_ERROR" : "DSL_WARNING"),
    severity: sev,
    message: i.message,
    ...(i.line ? { line: i.line } : {}),
    ...(i.fix ? { remediation: i.fix } : {}),
    ...(i.docs ? { docs: i.docs } : {}),
  };
};

export interface CheckOptions {
  style?: boolean;
}

export async function checkDiagram(
  client: Pick<McpClient, "validate" | "lint" | "capabilities">,
  change: DiagramChange,
  options: CheckOptions = {},
): Promise<CheckResult> {
  const result: CheckResult = { diagnostics: [], suppressedCount: 0 };
  if (change.loadError) return { ...result, unchecked: change.loadError };
  if (change.status === "deleted") return result;
  try {
    // Without the probe, "backend ignores style" would look exactly like "no style problems".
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
    else {
      result.unchecked = e.message;
      result.uncheckedKind = e.kind;
    }
  }
  return result;
}

const LEVEL: Record<Severity, AnnotationLevel> = { error: "error", warning: "warning", info: "notice" };

/** GitHub shows at most 10 error and 10 warning annotations per step. Notices are capped alike to be safe. */
export const ANNOTATION_LIMIT = 10;

export interface PlannedAnnotation {
  level: AnnotationLevel;
  message: string;
  file?: string;
  line?: number;
}

export function collectAnnotations(file: string, result: CheckResult): PlannedAnnotation[] {
  const out: PlannedAnnotation[] = result.diagnostics.map((d) => ({ level: LEVEL[d.severity], message: `[${d.ruleId}] ${d.message}`, file, line: d.line ?? 1 }));
  if (result.unchecked) out.push({ level: "warning", message: `[ANIMARK_UNCHECKED] This diagram was not checked: ${result.unchecked}`, file, line: 1 });
  return out;
}

export interface AnnotationPlan {
  emit: PlannedAnnotation[];
  /** Findings that will not appear as annotations. */
  hidden: number;
}

/**
 * Keeps what GitHub would show anyway, most severe first, and says so when it drops the rest.
 * `reserve` holds back slots for annotations the run adds later (the gate verdict, a comment failure).
 */
export function planAnnotations(all: readonly PlannedAnnotation[], reserve: { error: number; warning: number }): AnnotationPlan {
  const by = (level: AnnotationLevel): PlannedAnnotation[] => all.filter((a) => a.level === level);
  const [errors, warnings, notices] = [by("error"), by("warning"), by("notice")];
  const errorCap = ANNOTATION_LIMIT - reserve.error;
  const hiddenWith = (warningCap: number): number =>
    Math.max(0, errors.length - errorCap) + Math.max(0, warnings.length - warningCap) + Math.max(0, notices.length - ANNOTATION_LIMIT);
  let warningCap = ANNOTATION_LIMIT - reserve.warning;
  // The summary itself is a warning and needs a slot.
  if (hiddenWith(warningCap) > 0) warningCap -= 1;
  const hidden = hiddenWith(warningCap);
  const emit = [...errors.slice(0, errorCap), ...warnings.slice(0, Math.max(0, warningCap)), ...notices.slice(0, ANNOTATION_LIMIT)];
  if (hidden > 0) {
    emit.push({
      level: "warning",
      message: `Animark: ${hidden} more finding(s) not shown as annotations (GitHub shows at most 10 errors and 10 warnings per step); see the pull request comment or job summary.`,
    });
  }
  return { emit, hidden };
}

export function emitAnnotations(io: ActionsIo, planned: readonly PlannedAnnotation[]): void {
  for (const a of planned) annotate(io, a.level, a.message, { ...(a.file ? { file: a.file } : {}), ...(a.line ? { line: a.line } : {}) });
}

/** Fails closed: with a gate enabled, a diagram that could not be checked does not pass. `info` never counts. */
export function evaluateGate(results: readonly CheckResult[], failOn: FailOn, incomplete = false, onServiceError: OnServiceError = "fail"): GateSummary {
  const all = results.flatMap((r) => r.diagnostics);
  const errorCount = all.filter((d) => d.severity === "error").length;
  const warningCount = all.filter((d) => d.severity === "warning").length;
  const infoCount = all.filter((d) => d.severity === "info").length;
  const unchecked = results.filter((r) => r.unchecked);
  const uncheckedIgnored = onServiceError === "pass" ? unchecked.filter((r) => isServiceFailure(r.uncheckedKind)).length : 0;
  const blocked = errorCount > 0 || (failOn === "warning" && warningCount > 0) || unchecked.length - uncheckedIgnored > 0 || incomplete;
  return { errorCount, warningCount, infoCount, uncheckedCount: unchecked.length, uncheckedIgnored, gatePassed: failOn === "none" || !blocked };
}
