import { getInput, type ActionsIo } from "./actions-io";

export type FailOn = "error" | "warning" | "none";
export type CommentMode = "always" | "changes_only" | "off";
export type Theme = "light" | "dark";
/** The `locale` values of the server's render_diagram schema. */
export type Locale = "en" | "zh-CN";
export type OnServiceError = "fail" | "pass";

export interface Inputs {
  githubToken: string;
  apiUrl: string;
  apiKey?: string;
  files: string;
  failOn: FailOn;
  commentMode: CommentMode;
  theme: Theme;
  /** Run the visual-spec style rules (default off). */
  style: boolean;
  /** Render before/after previews (default on). */
  previews: boolean;
  /** Sent to render_diagram only when set; the server's own default is `en`. */
  locale?: Locale;
  onServiceError: OnServiceError;
}

export const DEFAULT_API_URL = "https://www.animark.org/api/mcp";
export const DEFAULT_FILES = "**/*.animark,**/*.amk";

/** A typo such as `fail_on: eror` must not silently weaken the gate. */
function choice<T extends string>(name: string, value: string, allowed: readonly T[], fallback: T): T {
  if (!value) return fallback;
  const found = allowed.find((a) => a.toLowerCase() === value.toLowerCase());
  if (!found) throw new Error(`Invalid input ${name}: expected one of ${allowed.join(" | ")}`);
  return found;
}

export function readInputs(io: ActionsIo): Inputs {
  const apiKey = getInput(io, "api_key");
  const locale = choice<Locale | "">("locale", getInput(io, "locale"), ["en", "zh-CN"], "");
  return {
    githubToken: getInput(io, "github_token"),
    apiUrl: getInput(io, "api_url") || DEFAULT_API_URL,
    ...(apiKey ? { apiKey } : {}),
    files: getInput(io, "files") || DEFAULT_FILES,
    failOn: choice("fail_on", getInput(io, "fail_on"), ["error", "warning", "none"], "error"),
    commentMode: choice("comment_mode", getInput(io, "comment_mode"), ["always", "changes_only", "off"], "always"),
    theme: choice("theme", getInput(io, "theme"), ["light", "dark"], "light"),
    style: choice("style", getInput(io, "style"), ["true", "false"], "false") === "true",
    previews: choice("previews", getInput(io, "previews"), ["true", "false"], "true") === "true",
    ...(locale ? { locale } : {}),
    onServiceError: choice("on_service_error", getInput(io, "on_service_error"), ["fail", "pass"], "fail"),
  };
}
