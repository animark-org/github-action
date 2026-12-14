// Minimal GitHub REST client over native fetch.

export interface PullFile {
  filename: string;
  status: string;
  previous_filename?: string;
}

export interface IssueComment {
  id: number;
  body?: string | null;
  user?: { login?: string; type?: string } | null;
}

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

export interface GitHubClientOptions {
  token: string;
  /** "owner/name" */
  repo: string;
  apiUrl?: string;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
}

const PER_PAGE = 100;
/** The list-files API stops at 3000 entries. */
const MAX_PAGES = 30;

export class GitHubClient {
  private readonly base: string;

  constructor(private readonly options: GitHubClientOptions) {
    this.base = `${(options.apiUrl || "https://api.github.com").replace(/\/+$/, "")}/repos/${options.repo}`;
  }

  private async request(method: "GET" | "POST" | "PATCH", url: string, body?: unknown, accept = "application/vnd.github+json"): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      let res: Response | undefined;
      let failure = "";
      try {
        res = await this.options.fetch(url, {
          method,
          headers: {
            Accept: accept,
            Authorization: `Bearer ${this.options.token}`,
            "User-Agent": "animark-github-action",
            "X-GitHub-Api-Version": "2022-11-28",
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
      }
      if (res?.ok) return res;
      // Only reads are retried: a repeated POST could create a second comment.
      const retryable = method === "GET" && (!res || res.status === 429 || res.status >= 500);
      if (retryable && attempt < 3) {
        await this.options.sleep(1000 * 2 ** (attempt - 1));
        continue;
      }
      throw new GitHubError(res?.status ?? 0, `GitHub API ${method} failed: ${res ? `HTTP ${res.status}` : failure}`);
    }
  }

  private async paginate<T>(url: string): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await this.request("GET", `${url}?per_page=${PER_PAGE}&page=${page}`);
      const items = (await res.json()) as T[];
      all.push(...items);
      if (items.length < PER_PAGE) break;
    }
    return all;
  }

  listPullFiles(pull: number): Promise<PullFile[]> {
    return this.paginate<PullFile>(`${this.base}/pulls/${pull}/files`);
  }

  /** The commit the PR diff is computed against; the base branch tip may have moved past it. */
  async getMergeBase(baseSha: string, headSha: string): Promise<string> {
    const res = await this.request("GET", `${this.base}/compare/${baseSha}...${headSha}?per_page=1`);
    const data = (await res.json()) as { merge_base_commit?: { sha?: string } };
    return data.merge_base_commit?.sha ?? baseSha;
  }

  async getFileText(path: string, ref: string): Promise<string> {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const res = await this.request("GET", `${this.base}/contents/${encoded}?ref=${encodeURIComponent(ref)}`, undefined, "application/vnd.github.raw+json");
    return res.text();
  }

  listComments(issue: number): Promise<IssueComment[]> {
    return this.paginate<IssueComment>(`${this.base}/issues/${issue}/comments`);
  }

  async createComment(issue: number, body: string): Promise<void> {
    await this.request("POST", `${this.base}/issues/${issue}/comments`, { body });
  }

  async updateComment(id: number, body: string): Promise<void> {
    await this.request("PATCH", `${this.base}/issues/comments/${id}`, { body });
  }

  /** Login behind a personal access token; installation tokens (github.token) cannot call /user. */
  async getViewerLogin(): Promise<string | undefined> {
    try {
      const res = await this.request("GET", `${this.base.replace(/\/repos\/.*$/, "")}/user`);
      return ((await res.json()) as { login?: string }).login;
    } catch {
      return undefined;
    }
  }
}
