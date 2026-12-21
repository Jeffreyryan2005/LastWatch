import { spawn } from "node:child_process";
import type { Severity, WorkItem } from "../types.js";

export interface TestRoundResult {
  readonly round: number;
  readonly passed: boolean;
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly failedTests: string[];
  readonly tailOutput: string;
}

export interface FlakeProbeSummary {
  readonly totalRuns: number;
  readonly passedRuns: number;
  readonly failedRuns: number;
  readonly rounds: TestRoundResult[];
  readonly flakyTests: Array<{
    readonly testName: string;
    readonly failCount: number;
    readonly passCount: number;
    readonly failureRate: number;
  }>;
  readonly deterministicFailures: string[];
}

function runShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number
): Promise<{ exitCode: number | null; output: string; durationMs: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, CI: "true", FORCE_COLOR: "0" }
    });
    const chunks: string[] = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      chunks.push(`\n[lastwatch] test command timed out after ${timeoutMs}ms`);
    }, timeoutMs);

    child.stdout.on("data", (buf: Buffer) => chunks.push(buf.toString("utf8")));
    child.stderr.on("data", (buf: Buffer) => chunks.push(buf.toString("utf8")));
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolve({
        exitCode,
        output: chunks.join(""),
        durationMs: Date.now() - started
      });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        exitCode: 1,
        output: err.message,
        durationMs: Date.now() - started
      });
    });
  });
}

/**
 * Extracts failing test names across common Node runners (vitest, jest, node:test).
 */
export function extractFailedTestNames(output: string): string[] {
  const names = new Set<string>();
  for (const rawLine of output.split(/\r?\n/u)) {
    const line = rawLine.trim();
    const vitestMatch = /^(?:FAIL|×|✕)\s+(\S.*)$/u.exec(line);
    if (vitestMatch?.[1]) {
      names.add(vitestMatch[1].trim().slice(0, 140));
      continue;
    }
    const nodeTestMatch = /^not ok \d+\s+-\s+(\S.*)$/u.exec(line);
    if (nodeTestMatch?.[1]) {
      names.add(nodeTestMatch[1].trim().slice(0, 140));
    }
  }
  return [...names];
}

export async function runRepeatedTests(
  command: string,
  cwd: string,
  runs: number,
  timeoutMs = 120_000,
  onRoundComplete?: (result: TestRoundResult) => void
): Promise<FlakeProbeSummary> {
  const rounds: TestRoundResult[] = [];
  const failureCounts = new Map<string, number>();

  for (let round = 1; round <= runs; round += 1) {
    const run = await runShellCommand(command, cwd, timeoutMs);
    const passed = run.exitCode === 0;
    const failedTests = passed ? [] : extractFailedTestNames(run.output);
    const normalizedFailed = failedTests.length > 0 ? failedTests : passed ? [] : [`exit_code_${run.exitCode ?? "null"}`];

    for (const testName of normalizedFailed) {
      failureCounts.set(testName, (failureCounts.get(testName) ?? 0) + 1);
    }

    const result: TestRoundResult = {
      round,
      passed,
      exitCode: run.exitCode,
      durationMs: run.durationMs,
      failedTests: normalizedFailed,
      tailOutput: run.output.slice(-1200)
    };
    rounds.push(result);
    onRoundComplete?.(result);
  }

  const passedRuns = rounds.filter((r) => r.passed).length;
  const failedRuns = runs - passedRuns;
  const flakyTests: FlakeProbeSummary["flakyTests"] = [];
  const deterministicFailures: string[] = [];

  for (const [testName, failCount] of failureCounts.entries()) {
    if (failCount === runs) {
      deterministicFailures.push(testName);
    } else if (failCount > 0) {
      flakyTests.push({
        testName,
        failCount,
        passCount: runs - failCount,
        failureRate: Number((failCount / runs).toFixed(2))
      });
    }
  }

  return {
    totalRuns: runs,
    passedRuns,
    failedRuns,
    rounds,
    flakyTests,
    deterministicFailures
  };
}

export function buildFlakyWorkItems(probe: FlakeProbeSummary): WorkItem[] {
  const now = new Date().toISOString();
  const items: WorkItem[] = [];

  for (const flake of probe.flakyTests) {
    const cleanId = flake.testName.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-").slice(0, 32);
    items.push({
      id: `flake-${cleanId}`,
      fingerprint: `flaky:${flake.testName}`,
      kind: "flaky_test",
      severity: flake.failureRate >= 0.4 ? "CRITICAL" : "MAJOR",
      title: `Flaky test: ${flake.testName}`,
      riskScore: Math.round(70 + flake.failureRate * 40),
      evidence: {
        testName: flake.testName,
        failureRate: flake.failureRate,
        summary: `Failed ${flake.failCount}/${probe.totalRuns} isolated runs (${Math.round(flake.failureRate * 100)}% flake rate).`
      },
      status: "pending",
      lastCompletedStep: "scouted",
      attempts: [],
      updatedAt: now
    });
  }

  return items;
}

export interface AuditVulnerabilityRaw {
  readonly name: string;
  readonly severity: string;
  readonly via: Array<string | { title?: string; url?: string; source?: number }>;
  readonly fixAvailable?: boolean | { name: string; version: string; isSemVerMajor?: boolean };
}

function mapAuditSeverity(raw: string): Severity {
  if (raw === "critical") return "BLOCKER";
  if (raw === "high") return "CRITICAL";
  if (raw === "moderate") return "MAJOR";
  return "MINOR";
}

export async function scanNpmAudit(cwd: string): Promise<WorkItem[]> {
  const result = await runShellCommand("npm audit --json --omit=dev", cwd, 60_000);
  if (!result.output.trim().startsWith("{")) return [];

  let parsed: { vulnerabilities?: Record<string, AuditVulnerabilityRaw> };
  try {
    parsed = JSON.parse(result.output) as { vulnerabilities?: Record<string, AuditVulnerabilityRaw> };
  } catch {
    return [];
  }

  const vulnerabilities = parsed.vulnerabilities ?? {};
  const now = new Date().toISOString();
  const items: WorkItem[] = [];

  for (const [pkg, info] of Object.entries(vulnerabilities)) {
    const isMajor = typeof info.fixAvailable === "object" && info.fixAvailable.isSemVerMajor === true;
    if (info.severity === "low" || info.severity === "info" || isMajor) continue;
    const firstAdvisory = info.via.find((entry) => typeof entry === "object");
    const advisoryTitle = firstAdvisory?.title ?? `${info.severity} vulnerability in ${pkg}`;

    items.push({
      id: `dep-${pkg.replaceAll(/[^a-z0-9]+/gu, "-").slice(0, 28)}`,
      fingerprint: `dep:${pkg}:${info.severity}`,
      kind: "dependency_vuln",
      severity: mapAuditSeverity(info.severity),
      title: `Dependency vulnerability: ${pkg} (${info.severity})`,
      riskScore: info.severity === "critical" ? 115 : info.severity === "high" ? 90 : 50,
      evidence: {
        packageName: pkg,
        ...(firstAdvisory?.source === undefined ? {} : { advisoryId: String(firstAdvisory.source) }),
        summary: `${advisoryTitle} (non-breaking fix available: ${String(Boolean(info.fixAvailable))}).`
      },
      status: "pending",
      lastCompletedStep: "scouted",
      attempts: [],
      updatedAt: now
    });
  }

  return items;
}
