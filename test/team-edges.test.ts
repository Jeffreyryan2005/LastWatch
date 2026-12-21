import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runShift } from "../src/agents/team.js";
import { loadConfig } from "../src/config.js";
import { ShiftStore } from "../src/state/store.js";

const tempDirs: string[] = [];

function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "lw-team-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "t@lastwatch.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "ignore" });
  writeFileSync(join(dir, "index.js"), "module.exports = { ok: true };\n", "utf8");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "team-fixture", scripts: { test: "node -e \"process.exit(0)\"" } }),
    "utf8"
  );
  execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  return dir;
}

afterEach(() => {
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe("runShift edge paths", () => {
  it("handles policy-blocked patches, opens a needs-human issue, logs item errors, and delivers webhook", async () => {
    const repoDir = initRepo();
    const runsDir = mkdtempSync(join(tmpdir(), "lw-team-runs-"));
    tempDirs.push(runsDir);
    const reportDir = join(runsDir, "report");
    const shiftId = "shift-edge-paths";
    const now = new Date().toISOString();

    const store = new ShiftStore(runsDir, shiftId);
    store.saveState({
      shiftId,
      startedAt: now,
      updatedAt: now,
      status: "running",
      targetRepo: repoDir,
      baseBranch: "main",
      cycleCount: 1,
      completedCycles: 0,
      items: [
        {
          id: "edge-policy",
          fingerprint: "sonar:S1:index.js",
          kind: "sonar_issue",
          severity: "MAJOR",
          title: "Protected/suppressed patch",
          riskScore: 100,
          evidence: { filePath: "index.js", line: 1, summary: "Try NOSONAR" },
          status: "pending",
          lastCompletedStep: "scouted",
          attempts: [],
          updatedAt: now
        },
        {
          id: "edge-throw",
          fingerprint: "sonar:S2:index.js",
          kind: "sonar_issue",
          severity: "MINOR",
          title: "Throws in fixExecutor",
          riskScore: 50,
          evidence: { filePath: "index.js", line: 1, summary: "Simulated error" },
          status: "pending",
          lastCompletedStep: "scouted",
          attempts: [],
          updatedAt: now
        }
      ],
      crashesRecovered: [],
      journal: {
        "cycle:1:scout": { completedAt: now, summary: "seeded" }
      },
      totalTirionCalls: 0,
      totalTokensUsed: 0
    });

    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes("/issues")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ html_url: "https://github.com/example/repo/issues/99", number: 99 }),
          text: async () => ""
        };
      }
      return { ok: true, status: 204, json: async () => ({}), text: async () => "" };
    });
    vi.stubGlobal("fetch", fetchMock);

    const config = loadConfig();
    config.target.repoPath = repoDir;
    config.target.flakeProbeRuns = 1;
    config.target.verifyPassRuns = 1;
    config.policy.openPullRequests = true;
    config.report.outputDir = reportDir;

    const result = await runShift({
      config,
      env: {
        omegaModel: "test:scripted",
        tirionBin: "tirion",
        sonarHostUrl: "https://sonarcloud.io",
        sonarToken: undefined,
        sonarOrganization: undefined,
        sonarProjectKey: undefined,
        githubToken: "gh-test",
        targetRepoOwner: "example",
        targetRepoName: "repo",
        morningReportWebhookUrl: "https://discord.example/webhook",
        runsDir
      },
      resumeShiftId: shiftId,
      maxCycles: 1,
      skipSleep: true,
      fixExecutor: async ({ worktreePath, item }) => {
        if (item.id === "edge-throw") {
          throw new Error("simulated boom");
        }
        writeFileSync(join(worktreePath, "index.js"), "// NOSONAR\nmodule.exports = { ok: true };\n", "utf8");
        return {
          sessionId: "sess-edge",
          omegaSessionId: "omega-edge",
          exitClassification: "success",
          exitCode: 0,
          stdout: "",
          stderr: "",
          durationMs: 5,
          tokensUsed: 10,
          summary: "Added NOSONAR"
        };
      }
    });

    const policyItem = result.state.items.find((i) => i.id === "edge-policy");
    const throwItem = result.state.items.find((i) => i.id === "edge-throw");
    expect(policyItem?.status).toBe("reverted");
    expect(policyItem?.issueUrl).toContain("/issues/99");
    expect(throwItem?.status).toBe("escalated");
    expect(readFileSync(result.reportPaths.markdownPath, "utf8")).toContain("NOSONAR");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
