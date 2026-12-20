#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { runShift } from "./agents/team.js";
import { loadConfig, loadEnvConfig } from "./config.js";
import { isGitRepo } from "./integrations/git-worktree.js";
import { SonarClient } from "./integrations/sonar.js";
import { writeMorningReportArtifacts } from "./report/morning-report.js";
import { ShiftStore } from "./state/store.js";

function parseFlag(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  return args[index + 1];
}

function checkBinary(name: string, versionArg = "--version"): string {
  const probe = spawnSync(name, [versionArg], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return `MISSING (${name})`;
  return (probe.stdout || probe.stderr).trim().split(/\r?\n/u)[0] ?? "OK";
}

function printHelp(): void {
  console.log(`LastWatch — overnight repo maintenance crew (Omega + Tirion + SonarQube)

Usage:
  lastwatch doctor                         Check Node, Git, Tirion, SonarQube, and GitHub readiness
  lastwatch shift [--config <path>] [--cycles <n>] [--no-sleep]
                                           Start a new unattended overnight shift
  lastwatch resume [--shift-id <id>] [--cycles <n>] [--no-sleep]
                                           Resume an interrupted shift from its last checkpoint
  lastwatch report [--shift-id <id>]       Regenerate MORNING_REPORT.md + morning-report.html
  lastwatch status [--shift-id <id>]       Print current shift summary
`);
}

async function runDoctor(): Promise<void> {
  const config = loadConfig();
  const env = loadEnvConfig();
  const sonar = new SonarClient(env);

  console.log("LastWatch Doctor");
  console.log("----------------");
  console.log(`Node.js:         ${process.version} (requires >=22.18.0)`);
  console.log(`Git repo:        ${isGitRepo(resolve(config.target.repoPath)) ? "OK" : "NOT A GIT REPO"}`);
  console.log(`Tirion CLI:      ${checkBinary(env.tirionBin)}`);
  console.log(`Omega model:     ${env.omegaModel}`);
  console.log(`SonarQube Cloud: ${sonar.isConfigured() ? `configured (${env.sonarProjectKey})` : "not configured"}`);
  console.log(`GitHub PR mode:  ${config.policy.openPullRequests ? (env.githubToken ? "enabled" : "missing GITHUB_TOKEN") : "local-only (safe default)"}`);
  console.log(`Runs directory:  ${env.runsDir}`);
}

async function runStatus(shiftIdArg?: string): Promise<void> {
  const env = loadEnvConfig();
  const shiftId = shiftIdArg ?? ShiftStore.loadLatestShiftId(env.runsDir);
  if (!shiftId) {
    console.log("No shifts recorded yet.");
    return;
  }
  const store = new ShiftStore(env.runsDir, shiftId);
  const state = store.loadState();
  if (!state) {
    console.log(`No state file for shift "${shiftId}".`);
    return;
  }
  const fixed = state.items.filter((i) => i.status === "pr_opened" || i.status === "fixed_local").length;
  const problems = state.items.filter((i) => i.status === "reverted" || i.status === "escalated" || i.status === "quarantined").length;
  console.log(`Shift:            ${state.shiftId}`);
  console.log(`Status:           ${state.status}`);
  console.log(`Cycles:           ${state.completedCycles}`);
  console.log(`Items tracked:    ${state.items.length} (fixed: ${fixed}, reverted/escalated: ${problems})`);
  console.log(`Crash recoveries: ${state.crashesRecovered.length}`);
  console.log(`Tirion calls:     ${state.totalTirionCalls} (${state.totalTokensUsed} tokens)`);
}

async function runReportCommand(shiftIdArg?: string, configPath?: string): Promise<void> {
  const config = loadConfig(configPath);
  const env = loadEnvConfig();
  const shiftId = shiftIdArg ?? ShiftStore.loadLatestShiftId(env.runsDir);
  if (!shiftId) {
    throw new Error("No shifts found in runs/ directory.");
  }
  const store = new ShiftStore(env.runsDir, shiftId);
  const state = store.loadState();
  if (!state) {
    throw new Error(`No saved state found for shift "${shiftId}".`);
  }
  const events = store.readEvents();
  const paths = writeMorningReportArtifacts(
    resolve(config.report.outputDir),
    state,
    events,
    config.report.timezone,
    config.report.webhookFormat
  );
  console.log(`Wrote:\n  ${paths.markdownPath}\n  ${paths.htmlPath}\n  ${paths.webhookJsonPath}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0] ?? "help";
  const configPath = parseFlag(args, "--config");
  const shiftIdArg = parseFlag(args, "--shift-id");
  const cyclesRaw = parseFlag(args, "--cycles");
  const maxCycles = cyclesRaw ? Number.parseInt(cyclesRaw, 10) : undefined;
  const skipSleep = args.includes("--no-sleep");

  if (command === "doctor") {
    await runDoctor();
    return;
  }

  if (command === "status") {
    await runStatus(shiftIdArg);
    return;
  }

  if (command === "report") {
    await runReportCommand(shiftIdArg, configPath);
    return;
  }

  if (command === "shift" || command === "resume") {
    const config = loadConfig(configPath);
    const env = loadEnvConfig();
    const resumeShiftId =
      command === "resume" ? (shiftIdArg ?? ShiftStore.loadLatestShiftId(env.runsDir)) : undefined;
    if (command === "resume" && !resumeShiftId) {
      throw new Error("Cannot resume: no previous shift found in runs/.");
    }

    const result = await runShift({
      config,
      env,
      ...(shiftIdArg && command === "shift" ? { shiftId: shiftIdArg } : {}),
      ...(resumeShiftId ? { resumeShiftId } : {}),
      ...(maxCycles !== undefined && Number.isFinite(maxCycles) ? { maxCycles } : {}),
      skipSleep,
      onEvent: (event) => {
        console.log(`[${event.ts}] [${event.agent}] ${event.kind}: ${event.message}`);
      }
    });
    console.log(`\nMorning report: ${result.reportPaths.htmlPath}`);
    return;
  }

  printHelp();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
