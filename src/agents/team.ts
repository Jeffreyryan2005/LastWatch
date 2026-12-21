import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import type { EnvConfig, LastWatchConfig } from "../config.js";
import { GitHubClient } from "../integrations/github.js";
import {
  collectWorkingDiff,
  commitAllChanges,
  createWorktree,
  pushBranch,
  removeWorktree,
  resetHardClean
} from "../integrations/git-worktree.js";
import { SonarClient } from "../integrations/sonar.js";
import { scanCandidateWorktree } from "../integrations/sonar-scan.js";
import { buildFlakyWorkItems, runRepeatedTests, scanNpmAudit } from "../integrations/tests.js";
import { runTirionWithRetry, type TirionFixResult } from "../integrations/tirion.js";
import { evaluatePatchPolicy } from "../policy/guardrails.js";
import { buildWebhookPayload, writeMorningReportArtifacts } from "../report/morning-report.js";
import { ShiftMemory } from "../state/memory.js";
import { ShiftStore, writeJsonAtomic } from "../state/store.js";
import type { AttemptRecord, ShiftEvent, ShiftState, WorkItem } from "../types.js";

export type FixExecutor = (input: {
  worktreePath: string;
  item: WorkItem;
  attempt: number;
  previousFailureReason?: string;
  timeoutMs: number;
  tirionBin: string;
  runsDir: string;
}) => Promise<TirionFixResult>;

export interface ShiftRunnerOptions {
  readonly config: LastWatchConfig;
  readonly env: EnvConfig;
  readonly shiftId?: string;
  readonly resumeShiftId?: string;
  readonly maxCycles?: number;
  readonly skipSleep?: boolean;
  readonly fixExecutor?: FixExecutor;
  readonly onEvent?: (event: ShiftEvent) => void;
}

export interface ShiftRunResult {
  readonly state: ShiftState;
  readonly reportPaths: {
    readonly markdownPath: string;
    readonly htmlPath: string;
    readonly webhookJsonPath: string;
  };
}

function createShiftId(): string {
  const iso = new Date().toISOString().replaceAll(":", "").replaceAll(".", "").slice(0, 15);
  return `shift-${iso.toLowerCase()}z`;
}

function emit(
  store: ShiftStore,
  state: ShiftState,
  event: Omit<ShiftEvent, "ts" | "shiftId" | "cycle">,
  onEvent?: (event: ShiftEvent) => void
): void {
  const full: ShiftEvent = {
    ts: new Date().toISOString(),
    shiftId: state.shiftId,
    cycle: state.cycleCount,
    ...event
  };
  store.appendEvent(full);
  onEvent?.(full);
}

function checkpointFileFor(runsDir: string, shiftId: string, itemId: string): string {
  return join(runsDir, shiftId, "checkpoints", `${itemId}.json`);
}

function buildOmegaItemWorkflow() {
  return defineWorkflow({
    id: "lastwatch-item-pipeline",
    name: "LastWatch Item Pipeline",
    steps: [
      inputStep("input"),
      toolStep("mechanic", "lastwatch_mechanic", {
        arguments: { itemId: "{{input.itemId}}" },
        retry: { maxAttempts: 2, backoffMs: 500 }
      }),
      toolStep("gatekeeper", "lastwatch_gatekeeper", {
        arguments: { itemId: "{{input.itemId}}" }
      }),
      toolStep("steward", "lastwatch_steward", {
        arguments: { itemId: "{{input.itemId}}" }
      }),
      outputStep("final", { inputFrom: "nodes.steward.content" })
    ]
  }).workflow;
}

function buildPrBody(item: WorkItem, attempt: AttemptRecord): string {
  return [
    `Automated overnight fix drafted by **Tirion** and orchestrated by **LastWatch (Omega)**.`,
    "",
    `### Evidence`,
    `- **Item:** \`${item.id}\` (${item.kind}, ${item.severity})`,
    `- **Summary:** ${item.evidence.summary}`,
    ...(item.evidence.rule ? [`- **SonarQube rule:** \`${item.evidence.rule}\``] : []),
    "",
    `### Verification`,
    `- **Repeated tests:** ${attempt.testPassCount}/${attempt.testRunCount} consecutive passes`,
    `- **SonarQube quality gate:** \`${attempt.qualityGateStatus ?? "SKIPPED"}\``,
    `- **Diff size:** ${attempt.diffLines} lines across ${attempt.filesChanged.length} file(s)`,
    `- **Policy guardrails:** passed (no suppressions, no skipped tests, no secrets)`,
    ...(attempt.tirionSessionId ? [`- **Tirion session:** \`${attempt.tirionSessionId}\``] : []),
    "",
    `Opened as a draft PR for morning human review.`
  ].join("\n");
}

export async function runShift(options: ShiftRunnerOptions): Promise<ShiftRunResult> {
  const { config, env } = options;
  const repoPath = resolve(config.target.repoPath);
  const worktreeRoot = resolve(repoPath, ".lastwatch", "worktrees");
  const sonar = new SonarClient(env);
  const github = new GitHubClient(env);
  const memory = new ShiftMemory(env.runsDir);
  const fixExecutor: FixExecutor = options.fixExecutor ?? runTirionWithRetry;

  const isResume = Boolean(options.resumeShiftId);
  const shiftId = options.resumeShiftId ?? options.shiftId ?? createShiftId();
  const store = new ShiftStore(env.runsDir, shiftId);

  let state: ShiftState;
  if (isResume) {
    const existing = store.loadState();
    if (!existing) {
      throw new Error(`No saved state found for shift "${shiftId}" in ${env.runsDir}.`);
    }
    const inFlight = existing.items.find(
      (i) => i.status === "fixing" || i.status === "verifying" || i.status === "triaged"
    );
    existing.status = "running";
    existing.crashesRecovered.push({
      detectedAt: new Date().toISOString(),
      ...(inFlight ? { resumedItemId: inFlight.id } : {}),
      resumedFromStep: inFlight?.lastCompletedStep ?? `cycle:${existing.completedCycles}`,
      skippedCompletedCount: Object.keys(existing.journal).length
    });
    store.saveState(existing);
    state = existing;
    emit(
      store,
      state,
      {
        agent: "supervisor",
        kind: "shift.resumed",
        ...(inFlight ? { itemId: inFlight.id } : {}),
        message: `Resumed shift ${shiftId} after interruption; skipping ${Object.keys(state.journal).length} completed step(s).`
      },
      options.onEvent
    );
  } else {
    state = {
      shiftId,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: "running",
      targetRepo: repoPath,
      baseBranch: config.target.baseBranch,
      cycleCount: 0,
      completedCycles: 0,
      items: [],
      crashesRecovered: [],
      journal: {},
      totalTirionCalls: 0,
      totalTokensUsed: 0
    };
    store.saveState(state);
    emit(
      store,
      state,
      {
        agent: "supervisor",
        kind: "shift.started",
        message: `Started LastWatch shift ${shiftId} on ${repoPath} (${config.schedule.shiftDurationHours}h target).`
      },
      options.onEvent
    );
  }

  const deadlineMs = Date.parse(state.startedAt) + config.schedule.shiftDurationHours * 3_600_000;
  const maxCycles =
    options.maxCycles ??
    Math.max(1, Math.ceil((config.schedule.shiftDurationHours * 60) / config.schedule.cycleIntervalMinutes));

  const runItemPipeline = async (item: WorkItem): Promise<void> => {
    const doneKey = `item:${item.id}:done`;
    if (store.isStepComplete(state, doneKey)) return;

    const branchName = `${config.target.branchPrefix}${item.id}`;
    let activeWorktree: string | undefined;

    const tools = new ToolRegistry();

    tools.register(
      tool({
        name: "lastwatch_mechanic",
        description: "Invoke Tirion in an isolated git worktree to draft a minimal patch.",
        inputSchema: { itemId: "string" },
        execute: async () => {
          const stepKey = `item:${item.id}:mechanic`;
          if (store.isStepComplete(state, stepKey)) {
            return { status: "already_completed", branchName: item.branchName ?? branchName };
          }

          item.status = "fixing";
          item.branchName = branchName;
          item.updatedAt = new Date().toISOString();
          store.upsertItem(state, item);

          activeWorktree = createWorktree(repoPath, config.target.baseBranch, branchName, worktreeRoot);
          const attemptNumber = item.attempts.length + 1;
          const prevReason = item.attempts.at(-1)?.reason;

          emit(
            store,
            state,
            {
              agent: "mechanic",
              kind: "mechanic.started",
              itemId: item.id,
              message: `Attempt ${attemptNumber}/${config.budget.maxAttemptsPerItem}: invoking Tirion on ${item.id}.`
            },
            options.onEvent
          );

          const tirionResult = await fixExecutor({
            worktreePath: activeWorktree,
            item,
            attempt: attemptNumber,
            ...(prevReason ? { previousFailureReason: prevReason } : {}),
            timeoutMs: config.budget.tirionTimeoutMs,
            tirionBin: env.tirionBin,
            runsDir: env.runsDir
          });

          state.totalTirionCalls += 1;
          state.totalTokensUsed += tirionResult.tokensUsed ?? 0;

          const diff = collectWorkingDiff(activeWorktree);
          const policy = evaluatePatchPolicy(
            {
              unifiedDiff: diff.unifiedDiff,
              filesChanged: diff.filesChanged,
              totalDiffLines: diff.totalDiffLines
            },
            config
          );

          emit(
            store,
            state,
            {
              agent: "mechanic",
              kind: "mechanic.finished",
              itemId: item.id,
              message: `Tirion ${tirionResult.exitClassification} in ${tirionResult.durationMs}ms (${diff.totalDiffLines} diff line(s), ${diff.filesChanged.length} file(s)).`,
              data: {
                sessionId: tirionResult.sessionId,
                omegaSessionId: tirionResult.omegaSessionId,
                exitClassification: tirionResult.exitClassification,
                tokensUsed: tirionResult.tokensUsed
              }
            },
            options.onEvent
          );

          emit(
            store,
            state,
            {
              agent: "gatekeeper",
              kind: "policy.checked",
              itemId: item.id,
              message: policy.allowed
                ? `Policy guardrails passed for ${item.id}.`
                : `Policy blocked ${item.id}: ${policy.violations.join("; ")}`
            },
            options.onEvent
          );

          const diffPreview = diff.unifiedDiff
            ? diff.unifiedDiff.split(/\r?\n/u).slice(0, 40).join("\n")
            : undefined;

          const provisional: AttemptRecord = {
            attempt: attemptNumber,
            startedAt: new Date(Date.now() - tirionResult.durationMs).toISOString(),
            finishedAt: new Date().toISOString(),
            ...(tirionResult.sessionId ? { tirionSessionId: tirionResult.sessionId } : {}),
            exitClassification: tirionResult.exitClassification,
            diffLines: diff.totalDiffLines,
            filesChanged: diff.filesChanged,
            ...(diffPreview ? { diffPreview } : {}),
            policyViolations: policy.violations,
            testPassCount: 0,
            testRunCount: 0,
            outcome:
              tirionResult.exitClassification !== "success"
                ? "tirion_failed"
                : policy.allowed
                  ? "passed"
                  : "policy_blocked",
            reason:
              tirionResult.exitClassification !== "success"
                ? tirionResult.summary
                : policy.allowed
                  ? "Drafted patch passed policy guardrails."
                  : policy.violations.join("; "),
            ...(tirionResult.tokensUsed === undefined ? {} : { tokensUsed: tirionResult.tokensUsed }),
            durationMs: tirionResult.durationMs
          };

          item.attempts.push(provisional);
          item.lastCompletedStep = "mechanic";
          item.updatedAt = new Date().toISOString();
          store.upsertItem(state, item);
          store.markStepComplete(state, stepKey, provisional.reason);
          return { outcome: provisional.outcome, worktreePath: activeWorktree };
        }
      })
    );

    tools.register(
      tool({
        name: "lastwatch_gatekeeper",
        description: "Verify candidate fix with repeated isolated tests and SonarQube quality gate.",
        inputSchema: { itemId: "string" },
        execute: async () => {
          const stepKey = `item:${item.id}:gatekeeper`;
          if (store.isStepComplete(state, stepKey)) {
            return { status: "already_completed" };
          }

          item.status = "verifying";
          store.upsertItem(state, item);
          const lastAttempt = item.attempts.at(-1);
          if (!lastAttempt || lastAttempt.outcome !== "passed") {
            item.lastCompletedStep = "gatekeeper";
            store.markStepComplete(state, stepKey, "Skipped verification due to mechanic/policy failure.");
            return { passed: false, reason: lastAttempt?.reason ?? "No patch available." };
          }

          const cwd = activeWorktree ?? createWorktree(repoPath, config.target.baseBranch, branchName, worktreeRoot);
          const probe = await runRepeatedTests(
            config.target.testCommand,
            cwd,
            config.target.verifyPassRuns
          );

          emit(
            store,
            state,
            {
              agent: "gatekeeper",
              kind: "gatekeeper.tests_finished",
              itemId: item.id,
              message: `Repeated tests: ${probe.passedRuns}/${probe.totalRuns} passed for ${item.id}.`
            },
            options.onEvent
          );

          let gateStatus: "OK" | "ERROR" | "WARN" | "SKIPPED" | "PR_PENDING" = "SKIPPED";
          let branchScanDetail: string | undefined;
          if (sonar.isConfigured()) {
            const activeScan = scanCandidateWorktree(cwd, branchName, env);
            const detailLower = activeScan.detail.toLowerCase();
            const branchPlanLimited =
              activeScan.ran &&
              activeScan.exitCode !== 0 &&
              detailLower.includes("not allowed to access data from non main branches");
            const autoAnalysisConflict =
              activeScan.ran &&
              activeScan.exitCode !== 0 &&
              (detailLower.includes("automatic analysis") ||
                detailLower.includes("repositorynotfoundexception"));
            if (activeScan.ran && !autoAnalysisConflict && !branchPlanLimited) {
              branchScanDetail = activeScan.detail;
              gateStatus = activeScan.exitCode === 0 ? "OK" : "ERROR";
            } else if (branchPlanLimited) {
              branchScanDetail =
                "SonarQube Free plan blocks non-main branch gates; deferring final gate check to GitHub Pull Request analysis.";
              gateStatus = "PR_PENDING";
            } else if (autoAnalysisConflict) {
              branchScanDetail =
                "SonarQube Automatic Analysis is enabled; fell back to remote quality-gate read (PR decoration scans the branch on push).";
            }
            const gate = await sonar.fetchQualityGate(
              activeScan.ran && !autoAnalysisConflict && !branchPlanLimited
                ? branchName
                : config.target.baseBranch
            ).catch(() => sonar.fetchQualityGate(config.target.baseBranch));
            state.latestGate = gate;
            if (!activeScan.ran || autoAnalysisConflict) {
              gateStatus = gate.status === "UNCONFIGURED" ? "SKIPPED" : gate.status;
            }
            emit(
              store,
              state,
              {
                agent: "gatekeeper",
                kind: "gatekeeper.sonar_checked",
                itemId: item.id,
                message:
                  branchScanDetail ??
                  `SonarQube gate check returned ${gateStatus} (${gate.openIssues} open issue(s)).`
              },
              options.onEvent
            );
          }

          const testsOk = probe.passedRuns === probe.totalRuns;
          const gateOk =
            !config.policy.requirePassingQualityGate ||
            gateStatus === "OK" ||
            gateStatus === "SKIPPED" ||
            gateStatus === "PR_PENDING";

          const updatedOutcome: AttemptRecord["outcome"] = !testsOk
            ? "tests_failed"
            : !gateOk
              ? "gate_failed"
              : "passed";
          const updatedReason = !testsOk
            ? `Only ${probe.passedRuns}/${probe.totalRuns} repeated test runs passed.`
            : !gateOk
              ? `SonarQube quality gate returned ${gateStatus}.`
              : `Passed ${probe.passedRuns}/${probe.totalRuns} test runs and SonarQube check (${gateStatus}).`;

          item.attempts[item.attempts.length - 1] = {
            ...lastAttempt,
            testPassCount: probe.passedRuns,
            testRunCount: probe.totalRuns,
            qualityGateStatus: gateStatus,
            outcome: updatedOutcome,
            reason: updatedReason
          };
          item.lastCompletedStep = "gatekeeper";
          item.updatedAt = new Date().toISOString();
          store.upsertItem(state, item);
          store.markStepComplete(state, stepKey, updatedReason);
          return { passed: updatedOutcome === "passed", reason: updatedReason };
        }
      })
    );

    tools.register(
      tool({
        name: "lastwatch_steward",
        description: "Commit and open draft PR on verified fix, or safely revert and record lesson.",
        inputSchema: { itemId: "string" },
        execute: async () => {
          const lastAttempt = item.attempts.at(-1);
          const worktreePath = activeWorktree;

          if (lastAttempt?.outcome === "passed" && worktreePath) {
            const commitSha = commitAllChanges(
              worktreePath,
              `fix(${item.kind}): ${item.title.slice(0, 64)}\n\nVerified by LastWatch Gatekeeper (${lastAttempt.testPassCount}/${lastAttempt.testRunCount} tests).`
            );
            item.commitSha = commitSha;

            if (config.policy.openPullRequests && github.isConfigured()) {
              pushBranch(worktreePath, branchName);
              const pr = await github.openPullRequest({
                title: `[LastWatch] ${item.title}`,
                body: buildPrBody(item, lastAttempt),
                head: branchName,
                base: config.target.baseBranch,
                draft: true
              });
              item.prUrl = pr.url;
              item.status = "pr_opened";
              item.finalReason = `Opened draft PR #${pr.number} after ${lastAttempt.testPassCount}/${lastAttempt.testRunCount} passing test runs.`;
              emit(
                store,
                state,
                {
                  agent: "steward",
                  kind: "steward.pr_opened",
                  itemId: item.id,
                  message: `Opened draft PR ${pr.url}`
                },
                options.onEvent
              );
            } else {
              item.status = "fixed_local";
              item.finalReason = `Committed ${commitSha.slice(0, 8)} on branch ${branchName} (${lastAttempt.testPassCount}/${lastAttempt.testRunCount} tests green).`;
            }

            memory.record({
              fingerprint: item.fingerprint,
              outcome: "fixed",
              reason: item.finalReason,
              recordedAt: new Date().toISOString(),
              attempts: item.attempts.length
            });
          } else {
            if (worktreePath) {
              resetHardClean(worktreePath);
            }
            item.status = item.attempts.length >= config.budget.maxAttemptsPerItem ? "escalated" : "reverted";
            item.finalReason = lastAttempt?.reason ?? "Verification failed; reverted safely.";
            if (config.policy.openPullRequests && github.isConfigured() && lastAttempt?.policyViolations.length) {
              try {
                const issue = await github.openIssue({
                  title: `[LastWatch] Needs human: ${item.title}`,
                  body: [
                    `LastWatch refused to apply an automated patch for \`${item.id}\` and reverted the worktree cleanly.`,
                    "",
                    `- **Evidence:** ${item.evidence.summary}`,
                    `- **Why refused:** ${item.finalReason}`,
                    `- **Policy blocks:** ${lastAttempt.policyViolations.join("; ")}`
                  ].join("\n"),
                  labels: ["lastwatch", "needs-human"]
                });
                item.issueUrl = issue.url;
              } catch {
                // Non-fatal: report still documents the refusal.
              }
            }
            memory.record({
              fingerprint: item.fingerprint,
              outcome: "rejected",
              reason: item.finalReason,
              recordedAt: new Date().toISOString(),
              attempts: item.attempts.length
            });
            emit(
              store,
              state,
              {
                agent: "steward",
                kind: item.status === "escalated" ? "item.escalated" : "item.reverted",
                itemId: item.id,
                message: `${item.status.toUpperCase()}: ${item.title} — ${item.finalReason}`
              },
              options.onEvent
            );
          }

          if (worktreePath) {
            removeWorktree(repoPath, worktreePath);
          }

          item.lastCompletedStep = "steward";
          item.updatedAt = new Date().toISOString();
          store.upsertItem(state, item);
          store.markStepComplete(state, doneKey, item.finalReason ?? item.status);
          return { status: item.status, reason: item.finalReason ?? "" };
        }
      })
    );

    const runtime = new OmegaRuntime({
      tools,
      providers: new ProviderRegistry()
    });

    const cpFile = checkpointFileFor(env.runsDir, shiftId, item.id);
    const runner = new AgentWorkflowRunner({
      runtime,
      onEvent: (event) => {
        if (event.kind === "workflow.checkpointed") {
          writeJsonAtomic(cpFile, {
            workflowRunId: event.workflowRunId,
            checkpoint: event.checkpoint
          });
        }
      }
    });

    const workflow = buildOmegaItemWorkflow();
    const runResult = existsSync(cpFile)
      ? await runner.resume(
          workflow,
          { input: { itemId: item.id } },
          {
            checkpoint: (
              JSON.parse(readFileSync(cpFile, "utf8")) as {
                checkpoint: Parameters<AgentWorkflowRunner["resume"]>[2] extends { checkpoint?: infer C } ? C : never;
              }
            ).checkpoint
          }
        )
      : await runner.run(workflow, { input: { itemId: item.id } });

    if (runResult.status === "failed") {
      const failedStep = runResult.steps.find((s) => s.status === "failed");
      throw new Error(failedStep?.error ?? `Omega workflow failed for ${item.id}.`);
    }
  };

  try {
    if (sonar.isConfigured() && !state.baselineGate) {
      state.baselineGate = await sonar.fetchQualityGate(config.target.baseBranch);
      state.latestGate = state.baselineGate;
      store.saveState(state);
    }

    for (let cycle = state.completedCycles + 1; cycle <= maxCycles; cycle += 1) {
      state.cycleCount = cycle;
      store.saveState(state);
      emit(
        store,
        state,
        {
          agent: "supervisor",
          kind: "shift.cycle_started",
          message: `Starting overnight cycle ${cycle}/${maxCycles}.`
        },
        options.onEvent
      );

      const scoutKey = `cycle:${cycle}:scout`;
      if (!store.isStepComplete(state, scoutKey)) {
        const [sonarItems, auditItems, flakeProbe] = await Promise.all([
          sonar.fetchActionableIssues(config, config.target.baseBranch).catch(() => [] as WorkItem[]),
          scanNpmAudit(repoPath).catch(() => [] as WorkItem[]),
          runRepeatedTests(config.target.testCommand, repoPath, config.target.flakeProbeRuns)
        ]);
        const flakyItems = buildFlakyWorkItems(flakeProbe);
        const discovered = [...sonarItems, ...auditItems, ...flakyItems];

        for (const candidate of discovered) {
          if (state.items.some((i) => i.fingerprint === candidate.fingerprint)) continue;
          if (memory.shouldSkip(candidate.fingerprint)) {
            candidate.status = "skipped";
            candidate.finalReason = "Skipped by ShiftMemory cooldown (previously fixed or rejected).";
          }
          state.items.push(candidate);
        }

        store.markStepComplete(
          state,
          scoutKey,
          `Discovered ${discovered.length} candidate(s) (${sonarItems.length} sonar, ${auditItems.length} audit, ${flakyItems.length} flaky).`
        );
        emit(
          store,
          state,
          {
            agent: "scout",
            kind: "scout.completed",
            message: `Scout found ${discovered.length} item(s); tests ${flakeProbe.passedRuns}/${flakeProbe.totalRuns} passed.`
          },
          options.onEvent
        );
      }

      const fixedSoFar = state.items.filter(
        (i) => i.status === "pr_opened" || i.status === "fixed_local"
      ).length;
      const remainingBudget = Math.max(0, config.budget.maxFixesPerShift - fixedSoFar);

      const queue = state.items
        .filter((i) => i.status === "pending" || i.status === "triaged" || i.status === "fixing" || i.status === "verifying")
        .sort((a, b) => b.riskScore - a.riskScore)
        .slice(0, remainingBudget);

      emit(
        store,
        state,
        {
          agent: "triage",
          kind: "triage.completed",
          message: `Triage queued ${queue.length} item(s) within remaining shift budget (${remainingBudget}).`
        },
        options.onEvent
      );

      for (const item of queue) {
        try {
          await runItemPipeline(item);
        } catch (itemError) {
          item.status = "escalated";
          item.finalReason = `Pipeline error: ${itemError instanceof Error ? itemError.message : String(itemError)}`;
          item.updatedAt = new Date().toISOString();
          store.upsertItem(state, item);
          emit(
            store,
            state,
            {
              agent: "supervisor",
              kind: "item.escalated",
              itemId: item.id,
              message: item.finalReason
            },
            options.onEvent
          );
        }
      }

      state.completedCycles = cycle;
      store.saveState(state);
      emit(
        store,
        state,
        {
          agent: "supervisor",
          kind: "shift.cycle_completed",
          message: `Cycle ${cycle}/${maxCycles} complete.`
        },
        options.onEvent
      );

      const hasMoreCycles = cycle < maxCycles;
      if (hasMoreCycles && !options.skipSleep && Date.now() < deadlineMs) {
        const sleepMs = Math.min(
          config.schedule.cycleIntervalMinutes * 60_000,
          Math.max(0, deadlineMs - Date.now())
        );
        if (sleepMs > 0) {
          await new Promise((resolveWait) => setTimeout(resolveWait, sleepMs));
        }
      }
    }

    if (sonar.isConfigured()) {
      state.latestGate = await sonar.fetchQualityGate(config.target.baseBranch);
    }

    state.status = "completed";
    state.finishedAt = new Date().toISOString();
    store.saveState(state);
    emit(
      store,
      state,
      {
        agent: "supervisor",
        kind: "shift.completed",
        message: `Shift ${shiftId} completed cleanly.`
      },
      options.onEvent
    );
  } catch (error) {
    state.status = "failed";
    store.saveState(state);
    emit(
      store,
      state,
      {
        agent: "supervisor",
        kind: "error",
        message: error instanceof Error ? error.message : String(error)
      },
      options.onEvent
    );
    throw error;
  }

  const events = store.readEvents();
  const reportPaths = writeMorningReportArtifacts(
    resolve(config.report.outputDir),
    state,
    events,
    config.report.timezone,
    config.report.webhookFormat
  );
  emit(
    store,
    state,
    {
      agent: "steward",
      kind: "report.generated",
      message: `Morning report written to ${reportPaths.htmlPath}`
    },
    options.onEvent
  );

  if (env.morningReportWebhookUrl) {
    try {
      const payload = buildWebhookPayload(state, config.report.webhookFormat);
      const res = await fetch(env.morningReportWebhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000)
      });
      emit(
        store,
        state,
        {
          agent: "steward",
          kind: "report.generated",
          message: res.ok
            ? `Delivered morning report webhook (HTTP ${res.status}).`
            : `Morning report webhook returned HTTP ${res.status}.`
        },
        options.onEvent
      );
    } catch (webhookError) {
      emit(
        store,
        state,
        {
          agent: "steward",
          kind: "error",
          message: `Morning report webhook failed: ${webhookError instanceof Error ? webhookError.message : String(webhookError)}`
        },
        options.onEvent
      );
    }
  }

  return { state, reportPaths };
}
