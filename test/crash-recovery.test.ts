import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runShift } from "../src/agents/team.js";
import { loadConfig } from "../src/config.js";
import { ShiftStore } from "../src/state/store.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initTargetRepo(dir: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "lastwatch@test.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "LastWatch Test"], { cwd: dir, stdio: "ignore" });
  writeFileSync(join(dir, "index.js"), "module.exports = { ok: true };\n", "utf8");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "target-fixture", scripts: { test: "node -e \"process.exit(0)\"" } }), "utf8");
  execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: dir, stdio: "ignore" });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
});

describe("pull-the-plug crash recovery", () => {
  it("resumes from disk checkpoint after SIGKILL without repeating finished steps", async () => {
    const repoDir = makeTempDir("lw-crash-repo-");
    const runsDir = makeTempDir("lw-crash-runs-");
    const reportDir = join(runsDir, "report");
    const effectsLog = join(runsDir, "effects.jsonl");
    const shiftId = "shift-crash-proof";
    initTargetRepo(repoDir);

    const store = new ShiftStore(runsDir, shiftId);
    const now = new Date().toISOString();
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
          id: "item-one",
          fingerprint: "sonar:S1:index.js:1",
          kind: "sonar_issue",
          severity: "CRITICAL",
          title: "First item completes before crash",
          riskScore: 100,
          evidence: { filePath: "index.js", line: 1, summary: "First item" },
          status: "pending",
          lastCompletedStep: "scouted",
          attempts: [],
          updatedAt: now
        },
        {
          id: "item-two",
          fingerprint: "sonar:S2:index.js:1",
          kind: "sonar_issue",
          severity: "MAJOR",
          title: "Second item crashes mid-flight",
          riskScore: 80,
          evidence: { filePath: "index.js", line: 1, summary: "Second item" },
          status: "pending",
          lastCompletedStep: "scouted",
          attempts: [],
          updatedAt: now
        }
      ],
      crashesRecovered: [],
      journal: {
        "cycle:1:scout": { completedAt: now, summary: "Seeded 2 items for crash test" }
      },
      totalTirionCalls: 0,
      totalTokensUsed: 0
    });

    const childScript = `
      import { appendFileSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      import { runShift } from ${JSON.stringify(pathToFileURL(resolve("dist/agents/team.js")).href)};
      import { loadConfig } from ${JSON.stringify(pathToFileURL(resolve("dist/config.js")).href)};

      const config = loadConfig();
      config.target.repoPath = ${JSON.stringify(repoDir)};
      config.target.flakeProbeRuns = 1;
      config.target.verifyPassRuns = 1;
      config.report.outputDir = ${JSON.stringify(reportDir)};

      await runShift({
        config,
        env: {
          omegaModel: "test:scripted",
          tirionBin: "tirion",
          sonarHostUrl: "https://sonarcloud.io",
          sonarToken: undefined,
          sonarOrganization: undefined,
          sonarProjectKey: undefined,
          githubToken: undefined,
          targetRepoOwner: undefined,
          targetRepoName: undefined,
          morningReportWebhookUrl: undefined,
          runsDir: ${JSON.stringify(runsDir)}
        },
        resumeShiftId: ${JSON.stringify(shiftId)},
        maxCycles: 1,
        skipSleep: true,
        fixExecutor: async ({ worktreePath, item }) => {
          appendFileSync(${JSON.stringify(effectsLog)}, JSON.stringify({ itemId: item.id, phase: "started" }) + "\\n");
          if (item.id === "item-two") {
            await new Promise(() => setInterval(() => {}, 1000));
          }
          writeFileSync(join(worktreePath, "index.js"), "module.exports = { ok: true, fixed: true };\\n", "utf8");
          return {
            sessionId: "sess-item-one",
            omegaSessionId: "omega-1",
            exitClassification: "success",
            exitCode: 0,
            stdout: "",
            stderr: "",
            durationMs: 10,
            tokensUsed: 100,
            summary: "Fixed item one"
          };
        }
      });
    `;

    const childPath = join(runsDir, "crash-child.mjs");
    writeFileSync(childPath, childScript, "utf8");

    let childStdout = "";
    let childStderr = "";
    const child = spawn(process.execPath, [childPath], { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout?.on("data", (buf: Buffer) => {
      childStdout += buf.toString("utf8");
    });
    child.stderr?.on("data", (buf: Buffer) => {
      childStderr += buf.toString("utf8");
    });
    const exited = new Promise<void>((res) => child.once("exit", () => res()));

    try {
      const deadline = Date.now() + 25_000;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) break;
        if (existsSync(effectsLog) && readFileSync(effectsLog, "utf8").includes("item-two")) {
          break;
        }
        await new Promise((res) => setTimeout(res, 50));
      }
      expect(
        existsSync(effectsLog),
        `Child stdout: ${childStdout}\nChild stderr: ${childStderr}`
      ).toBe(true);
      expect(
        readFileSync(effectsLog, "utf8"),
        `Child stdout: ${childStdout}\nChild stderr: ${childStderr}`
      ).toContain("item-two");
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await exited;
      }
    }

    const config = loadConfig();
    config.target.repoPath = repoDir;
    config.target.flakeProbeRuns = 1;
    config.target.verifyPassRuns = 1;
    config.report.outputDir = reportDir;

    const resumed = await runShift({
      config,
      env: {
        omegaModel: "test:scripted",
        tirionBin: "tirion",
        sonarHostUrl: "https://sonarcloud.io",
        sonarToken: undefined,
        sonarOrganization: undefined,
        sonarProjectKey: undefined,
        githubToken: undefined,
        targetRepoOwner: undefined,
        targetRepoName: undefined,
        morningReportWebhookUrl: undefined,
        runsDir
      },
      resumeShiftId: shiftId,
      maxCycles: 1,
      skipSleep: true,
      fixExecutor: async ({ worktreePath, item }) => {
        appendFileSync(effectsLog, `${JSON.stringify({ itemId: item.id, phase: "resumed" })}\n`);
        writeFileSync(join(worktreePath, "index.js"), "module.exports = { ok: true, fixed: 2 };\n", "utf8");
        return {
          sessionId: `sess-${item.id}`,
          omegaSessionId: `omega-${item.id}`,
          exitClassification: "success",
          exitCode: 0,
          stdout: "",
          stderr: "",
          durationMs: 10,
          tokensUsed: 120,
          summary: `Fixed ${item.id}`
        };
      }
    });

    const lines = readFileSync(effectsLog, "utf8")
      .trim()
      .split(/\r?\n/u)
      .map((line) => JSON.parse(line) as { itemId: string; phase: string });

    const itemOneCalls = lines.filter((l) => l.itemId === "item-one");
    expect(itemOneCalls).toHaveLength(1);
    expect(resumed.state.status).toBe("completed");
    expect(resumed.state.crashesRecovered.length).toBeGreaterThanOrEqual(2);
    expect(existsSync(resumed.reportPaths.htmlPath)).toBe(true);
    expect(readFileSync(resumed.reportPaths.markdownPath, "utf8")).toContain("Crash Recovery Log");
  });
});
