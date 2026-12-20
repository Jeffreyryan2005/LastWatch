import type { EnvConfig } from "../config.js";

export interface PullRequestInput {
  readonly title: string;
  readonly body: string;
  readonly head: string;
  readonly base: string;
  readonly draft?: boolean;
}

export interface IssueInput {
  readonly title: string;
  readonly body: string;
  readonly labels?: string[];
}

export class GitHubClient {
  private readonly token: string | undefined;
  private readonly owner: string | undefined;
  private readonly repo: string | undefined;

  public constructor(env: EnvConfig) {
    this.token = env.githubToken;
    this.owner = env.targetRepoOwner;
    this.repo = env.targetRepoName;
  }

  public isConfigured(): boolean {
    return Boolean(this.token && this.owner && this.repo);
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    if (!this.token || !this.owner || !this.repo) {
      throw new Error("GitHub client is not configured (GITHUB_TOKEN, TARGET_REPO_OWNER, TARGET_REPO_NAME).");
    }
    const response = await fetch(`https://api.github.com/repos/${this.owner}/${this.repo}${path}`, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28"
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000)
    });
    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`GitHub API ${path} failed (${response.status}): ${detail.slice(0, 240)}`);
    }
    return (await response.json()) as T;
  }

  public async openPullRequest(input: PullRequestInput): Promise<{ url: string; number: number }> {
    const result = await this.post<{ html_url: string; number: number }>("/pulls", {
      title: input.title,
      body: input.body,
      head: input.head,
      base: input.base,
      draft: input.draft ?? true
    });
    return { url: result.html_url, number: result.number };
  }

  public async openIssue(input: IssueInput): Promise<{ url: string; number: number }> {
    const result = await this.post<{ html_url: string; number: number }>("/issues", {
      title: input.title,
      body: input.body,
      labels: input.labels ?? ["lastwatch", "needs-human"]
    });
    return { url: result.html_url, number: result.number };
  }
}
