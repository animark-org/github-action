// The small part of the Actions toolkit protocol this action needs (no runtime dependencies).
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

export type Env = Record<string, string | undefined>;
export type AnnotationLevel = "error" | "warning" | "notice";

export interface ActionsIo {
  env: Env;
  /** One line to stdout: the runner parses workflow commands from it. */
  write(line: string): void;
}

export const getInput = (io: ActionsIo, name: string): string => (io.env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();

/** Last line of defence for log lines, annotations, summaries and comments: Animark keys and bearer credentials. */
export function redact(s: string): string {
  return s.replace(/\bamk_[A-Za-z0-9_-]{4,}/g, "***").replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer ***");
}

// Escaping keeps file names and messages from a pull request from injecting further workflow commands.
const escapeData = (s: string): string => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escapeProperty = (s: string): string => escapeData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");

export function annotate(io: ActionsIo, level: AnnotationLevel, message: string, at: { file?: string; line?: number } = {}): void {
  const props = [at.file ? `file=${escapeProperty(at.file)}` : "", at.file && at.line ? `line=${at.line}` : ""].filter(Boolean).join(",");
  io.write(`::${level}${props ? ` ${props}` : ""}::${escapeData(redact(message))}`);
}

export function info(io: ActionsIo, message: string): void {
  io.write(redact(message).replace(/[\r\n]+/g, " ").replace(/^::/, ": :"));
}

export function mask(io: ActionsIo, secret: string): void {
  if (secret) io.write(`::add-mask::${escapeData(secret)}`);
}

export function setOutput(io: ActionsIo, name: string, value: string): void {
  const file = io.env.GITHUB_OUTPUT;
  if (!file) return;
  const delimiter = `animark_${randomUUID()}`;
  appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`, "utf8");
}

export function writeJobSummary(io: ActionsIo, markdown: string): void {
  const file = io.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${redact(markdown)}\n`, "utf8");
}
