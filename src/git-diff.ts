import type { GitHubClient, PullFile } from "./github";

export type ChangeStatus = "added" | "modified" | "deleted" | "renamed";

export interface PullRequestRef {
  number: number;
  baseSha: string;
  headSha: string;
  changedFiles?: number;
}

export interface DiagramChange {
  path: string;
  previousPath?: string;
  status: ChangeStatus;
  /** Empty for added files. */
  before: string;
  /** Empty for deleted files. */
  after: string;
  /** Set when a revision could not be downloaded. */
  loadError?: string;
}

export function parsePullRequestEvent(eventName: string | undefined, payload: unknown): PullRequestRef | null {
  if (eventName !== "pull_request" && eventName !== "pull_request_target") return null;
  const pr = (payload as { pull_request?: { number?: number; changed_files?: number; base?: { sha?: string }; head?: { sha?: string } } } | null)?.pull_request;
  if (!pr?.number || !pr.base?.sha || !pr.head?.sha) return null;
  return { number: pr.number, baseSha: pr.base.sha, headSha: pr.head.sha, ...(typeof pr.changed_files === "number" ? { changedFiles: pr.changed_files } : {}) };
}

interface Selected {
  path: string;
  previousPath?: string;
  status: ChangeStatus;
}

function select(file: PullFile, matches: (p: string) => boolean): Selected | null {
  const now = matches(file.filename);
  const before = file.previous_filename !== undefined && matches(file.previous_filename);
  if (file.status === "renamed" && file.previous_filename) {
    if (now) return { path: file.filename, previousPath: file.previous_filename, status: "renamed" };
    // Renamed out of the watched set: the diagram is gone.
    return before ? { path: file.previous_filename, status: "deleted" } : null;
  }
  if (!now || file.status === "unchanged") return null;
  if (file.status === "removed") return { path: file.filename, status: "deleted" };
  return { path: file.filename, status: file.status === "added" || file.status === "copied" ? "added" : "modified" };
}

export async function collectDiagramChanges(
  github: Pick<GitHubClient, "listPullFiles" | "getMergeBase" | "getFileText">,
  pr: PullRequestRef,
  matches: (p: string) => boolean,
): Promise<{ changes: DiagramChange[]; truncated: boolean }> {
  const files = await github.listPullFiles(pr.number);
  const truncated = pr.changedFiles !== undefined && pr.changedFiles > files.length;
  const selected = files.map((f) => select(f, matches)).filter((s): s is Selected => s !== null);
  if (selected.length === 0) return { changes: [], truncated };

  const baseSha = await github.getMergeBase(pr.baseSha, pr.headSha).catch(() => pr.baseSha);
  const changes: DiagramChange[] = [];
  for (const s of selected) {
    const change: DiagramChange = { ...s, before: "", after: "" };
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
