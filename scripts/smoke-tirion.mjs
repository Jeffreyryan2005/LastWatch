import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { runTirionFixWithOmega } from "../dist/integrations/tirion.js";

const gitBin = process.platform === "win32" ? "C:\\Program Files\\Git\\cmd\\git.exe" : "/usr/bin/git";
const tirionCandidate =
  process.env.TIRION_BIN ||
  (process.platform === "win32" && process.env.LOCALAPPDATA
    ? resolve(process.env.LOCALAPPDATA, "Programs", "tirion", "tirion.exe")
    : "tirion");

const workDir = mkdtempSync(join(tmpdir(), "lastwatch-smoke-"));
const runsDir = mkdtempSync(join(tmpdir(), "lastwatch-smoke-runs-"));

try {
  execFileSync(gitBin, ["init", "-b", "main"], { cwd: workDir, stdio: "ignore" });
  execFileSync(gitBin, ["config", "user.email", "smoke@lastwatch.local"], { cwd: workDir, stdio: "ignore" });
  execFileSync(gitBin, ["config", "user.name", "LastWatch Smoke"], { cwd: workDir, stdio: "ignore" });
  writeFileSync(
    join(workDir, "math.js"),
    "export function add(a, b) {\n  return a - b;\n}\n",
    "utf8"
  );
  execFileSync(gitBin, ["add", "-A"], { cwd: workDir, stdio: "ignore" });
  execFileSync(gitBin, ["commit", "-m", "seed buggy add()"], { cwd: workDir, stdio: "ignore" });

  console.log(`Running live Omega -> Tirion smoke test using: ${tirionCandidate}`);
  const result = await runTirionFixWithOmega({
    worktreePath: workDir,
    item: {
      id: "smoke-add-bug",
      fingerprint: "smoke:add",
      kind: "sonar_issue",
      severity: "BLOCKER",
      title: "BUG: add() subtracts instead of adding",
      riskScore: 100,
      evidence: { filePath: "math.js", line: 2, summary: "add(a, b) returns a - b instead of a + b." },
      status: "fixing",
      lastCompletedStep: "triaged",
      attempts: [],
      updatedAt: new Date().toISOString()
    },
    attempt: 1,
    timeoutMs: 120_000,
    tirionBin: existsSync(tirionCandidate) ? tirionCandidate : "tirion",
    runsDir
  });

  const updated = readFileSync(join(workDir, "math.js"), "utf8");
  console.log(`Exit classification: ${result.exitClassification} (code: ${String(result.exitCode)})`);
  console.log(`Omega session ID:    ${result.omegaSessionId}`);
  console.log(`Tirion session ID:   ${result.sessionId ?? "n/a"}`);
  console.log(`Tokens used:         ${String(result.tokensUsed ?? "n/a")}`);
  console.log(`Duration:            ${result.durationMs}ms`);
  console.log(`Updated math.js:\n${updated}`);

  if (result.exitClassification !== "success" || !updated.includes("a + b")) {
    console.error("Smoke test did not produce the expected fix. Check Tirion provider login via `tirion`.");
    process.exitCode = 1;
  } else {
    console.log("SUCCESS: Omega -> Tirion headless handoff works end-to-end.");
  }
} finally {
  rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  rmSync(runsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}
