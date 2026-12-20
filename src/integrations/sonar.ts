import type { EnvConfig, LastWatchConfig } from "../config.js";
import type { QualityGateSnapshot, Severity, WorkItem } from "../types.js";

interface SonarGateConditionRaw {
  metricKey: string;
  status: string;
  actualValue?: string;
  errorThreshold?: string;
}

interface SonarGateResponse {
  projectStatus: {
    status: "OK" | "ERROR" | "WARN" | "NONE";
    conditions?: SonarGateConditionRaw[];
  };
}

interface SonarIssueRaw {
  key: string;
  rule: string;
  severity: Severity;
  component: string;
  line?: number;
  message: string;
  type: "BUG" | "VULNERABILITY" | "CODE_SMELL" | "SECURITY_HOTSPOT";
}

interface SonarIssuesResponse {
  total: number;
  issues: SonarIssueRaw[];
}

export class SonarClient {
  private readonly hostUrl: string;
  private readonly token: string | undefined;
  private readonly projectKey: string | undefined;

  public constructor(env: EnvConfig) {
    this.hostUrl = env.sonarHostUrl;
    this.token = env.sonarToken;
    this.projectKey = env.sonarProjectKey;
  }

  public isConfigured(): boolean {
    return Boolean(this.projectKey);
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.token) {
      headers.Authorization = `Basic ${Buffer.from(`${this.token}:`).toString("base64")}`;
    }
    return headers;
  }

  private async getJson<T>(path: string, params: Record<string, string>): Promise<T> {
    const url = new URL(`${this.hostUrl}${path}`);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    const response = await fetch(url, {
      headers: this.headers(),
      signal: AbortSignal.timeout(20_000)
    });
    if (!response.ok) {
      throw new Error(`SonarQube API ${path} returned HTTP ${response.status}`);
    }
    return (await response.json()) as T;
  }

  public async fetchQualityGate(branch?: string): Promise<QualityGateSnapshot> {
    const checkedAt = new Date().toISOString();
    if (!this.projectKey) {
      return {
        checkedAt,
        status: "UNCONFIGURED",
        openIssues: 0,
        blockerCount: 0,
        criticalCount: 0,
        bugs: 0,
        vulnerabilities: 0,
        codeSmells: 0,
        conditions: []
      };
    }

    const gateParams: Record<string, string> = { projectKey: this.projectKey };
    if (branch) gateParams.branch = branch;

    const [gate, issues] = await Promise.all([
      this.getJson<SonarGateResponse>("/api/qualitygates/project_status", gateParams),
      this.getJson<SonarIssuesResponse>("/api/issues/search", {
        componentKeys: this.projectKey,
        resolved: "false",
        ps: "100",
        ...(branch ? { branch } : {})
      })
    ]);

    const status = gate.projectStatus.status === "NONE" ? "WARN" : gate.projectStatus.status;
    let blockerCount = 0;
    let criticalCount = 0;
    let bugs = 0;
    let vulnerabilities = 0;
    let codeSmells = 0;

    for (const issue of issues.issues) {
      if (issue.severity === "BLOCKER") blockerCount += 1;
      if (issue.severity === "CRITICAL") criticalCount += 1;
      if (issue.type === "BUG") bugs += 1;
      if (issue.type === "VULNERABILITY") vulnerabilities += 1;
      if (issue.type === "CODE_SMELL") codeSmells += 1;
    }

    return {
      checkedAt,
      status,
      openIssues: issues.total,
      blockerCount,
      criticalCount,
      bugs,
      vulnerabilities,
      codeSmells,
      conditions: (gate.projectStatus.conditions ?? []).map((condition) => ({
        metricKey: condition.metricKey,
        status: condition.status,
        ...(condition.actualValue === undefined ? {} : { actualValue: condition.actualValue }),
        ...(condition.errorThreshold === undefined ? {} : { errorThreshold: condition.errorThreshold })
      }))
    };
  }

  public async fetchActionableIssues(config: LastWatchConfig, branch?: string): Promise<WorkItem[]> {
    if (!this.projectKey) return [];

    const response = await this.getJson<SonarIssuesResponse>("/api/issues/search", {
      componentKeys: this.projectKey,
      resolved: "false",
      severities: config.policy.allowedSeverities.join(","),
      types: config.policy.allowedTypes.join(","),
      ps: "50",
      ...(branch ? { branch } : {})
    });

    const now = new Date().toISOString();
    const seenRuleFile = new Set<string>();
    const items: WorkItem[] = [];
    for (const issue of response.issues) {
      const filePath = issue.component.includes(":")
        ? issue.component.split(":").slice(1).join(":")
        : issue.component;

      // Group repeated occurrences of the same rule in the same file into one PR.
      const dedupeKey = `${issue.rule}:${filePath}`;
      if (seenRuleFile.has(dedupeKey)) continue;
      seenRuleFile.add(dedupeKey);

      items.push({
        id: `sonar-${issue.key}`,
        fingerprint: `sonar:${issue.rule}:${filePath}`,
        kind: "sonar_issue",
        severity: issue.severity,
        title: `${issue.type}: ${issue.message}`,
        riskScore: scoreSonarRisk(issue),
        evidence: {
          filePath,
          ...(issue.line === undefined ? {} : { line: issue.line }),
          rule: issue.rule,
          sonarKey: issue.key,
          summary: `${issue.severity} ${issue.type} (${issue.rule}) at ${filePath}:${issue.line ?? 0} — ${issue.message}`
        },
        status: "pending",
        lastCompletedStep: "scouted",
        attempts: [],
        updatedAt: now
      });
    }
    return items;
  }
}

function scoreSonarRisk(issue: SonarIssueRaw): number {
  const severityWeight: Record<Severity, number> = {
    BLOCKER: 100,
    CRITICAL: 80,
    MAJOR: 55,
    MINOR: 30,
    INFO: 10
  };
  const typeBonus = issue.type === "VULNERABILITY" ? 20 : issue.type === "BUG" ? 15 : 5;
  return severityWeight[issue.severity] + typeBonus;
}
