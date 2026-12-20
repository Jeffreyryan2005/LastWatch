import { join } from "node:path";
import {
  FileSubagentSessionStore,
  LocalSandbox,
  SubagentSupervisor,
  createShellSubagentProfile
} from "@future-agi/omega-core";
import type { TirionExitClassification, WorkItem } from "../types.js";

export interface TirionFixRequest {
  readonly worktreePath: string;
  readonly item: WorkItem;
  readonly attempt: number;
  readonly previousFailureReason?: string;
  readonly timeoutMs: number;
  readonly tirionBin: string;
  readonly runsDir: string;
}

export interface TirionFixResult {
  readonly sessionId?: string;
  readonly omegaSessionId: string;
  readonly exitClassification: TirionExitClassification;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly tokensUsed?: number;
  readonly durationMs: number;
  readonly summary: string;
}

interface TirionResultPayload {
  session_id?: string;
  exit_classification?: string;
  summary?: string;
  response?: string;
  usage?: {
    total_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
  };
}

export function buildTirionPrompt(item: WorkItem, attempt: number, previousFailureReason?: string): string {
  const lines = [
    "You are acting as a careful overnight maintenance engineer inside an isolated git worktree.",
    `Task (${item.kind}, ${item.severity}): ${item.title}`,
    `Evidence: ${item.evidence.summary}`
  ];

  if (item.evidence.filePath) {
    lines.push(`Target file: ${item.evidence.filePath}${item.evidence.line ? `:${item.evidence.line}` : ""}`);
  }
  if (item.evidence.rule) {
    lines.push(`SonarQube rule: ${item.evidence.rule}`);
  }
  if (previousFailureReason) {
    lines.push(
      `Previous attempt (#${attempt - 1}) was REVERTED because: ${previousFailureReason}. Avoid repeating that mistake.`
    );
  }

  lines.push(
    "Strict rules:",
    "1. Make the smallest possible fix that genuinely solves the root cause.",
    "2. Never add NOSONAR, eslint-disable, @ts-ignore, @ts-expect-error, or test .skip/.only.",
    "3. Never touch sonar-project.properties, .github/workflows/, .env, or LICENSE.",
    "4. Do not commit; leave your changes in the working tree for Gatekeeper verification.",
    "5. If the issue cannot be fixed safely with high confidence, make zero edits and explain why."
  );

  return lines.join("\n");
}

function classifyExit(
  rawClassification: string | undefined,
  exitCode: number | null,
  status: string
): TirionExitClassification {
  if (status === "timed_out" || status === "cancelled") return "cancelled";
  if (exitCode === 75) return "connection_lost";
  if (rawClassification === "success") return "success";
  if (rawClassification === "incomplete") return "incomplete";
  if (rawClassification === "cancelled") return "cancelled";
  if (rawClassification === "permission_fail") return "permission_fail";
  if (rawClassification === "connection_lost") return "connection_lost";
  return exitCode === 0 ? "success" : "error";
}

function parseResultJson(stdout: string): TirionResultPayload | undefined {
  const trimmed = stdout.trim();
  if (!trimmed) return undefined;
  const start = trimmed.lastIndexOf("{");
  if (start === -1) return undefined;
  try {
    return JSON.parse(trimmed.slice(start)) as TirionResultPayload;
  } catch {
    return undefined;
  }
}

/**
 * Supervises headless `tirion --prompt` through Omega's SubagentSupervisor and
 * LocalSandbox so every coding invocation is persisted, traceable, and bounded
 * by a strict timeout and clean environment policy.
 */
export async function runTirionFixWithOmega(request: TirionFixRequest): Promise<TirionFixResult> {
  const started = Date.now();
  const prompt = buildTirionPrompt(request.item, request.attempt, request.previousFailureReason);
  const storePath = join(request.runsDir, "tirion-subagent-sessions.json");
  const supervisor = new SubagentSupervisor({
    supervisorId: "lastwatch-mechanic",
    store: new FileSubagentSessionStore(storePath)
  });

  const profile = createShellSubagentProfile({
    id: `tirion-${request.item.id}-a${request.attempt}`,
    name: `Tirion fixer (${request.item.id})`,
    command: request.tirionBin,
    args: [
      "-C",
      request.worktreePath,
      "--prompt",
      "-",
      "--format",
      "result-json",
      "--timeout",
      String(Math.floor(request.timeoutMs / 1000))
    ],
    timeoutMs: request.timeoutMs + 10_000
  });

  const sandbox = new LocalSandbox({
    mode: "local",
    root: request.worktreePath,
    inheritEnv: true
  });

  const session = await supervisor.start({
    task: prompt,
    profile,
    sandbox
  });

  const finished = await supervisor.wait(session.id);
  const stdout = finished.result?.stdout ?? "";
  const stderr = finished.result?.stderr ?? "";
  const exitCode = finished.result?.exitCode ?? null;
  const parsed = parseResultJson(stdout);
  const exitClassification = classifyExit(parsed?.exit_classification, exitCode, finished.status);
  const tokensUsed =
    parsed?.usage?.total_tokens ??
    ((parsed?.usage?.input_tokens ?? 0) + (parsed?.usage?.output_tokens ?? 0) || undefined);

  return {
    ...(parsed?.session_id ? { sessionId: parsed.session_id } : {}),
    omegaSessionId: finished.id,
    exitClassification,
    exitCode,
    stdout,
    stderr,
    ...(tokensUsed === undefined ? {} : { tokensUsed }),
    durationMs: Date.now() - started,
    summary:
      parsed?.summary ??
      parsed?.response?.slice(0, 240) ??
      (exitClassification === "success"
        ? "Tirion exited cleanly."
        : `Tirion ended with ${exitClassification} (exit ${String(exitCode)}).`)
  };
}

export async function runTirionWithRetry(request: TirionFixRequest, maxRetries = 2): Promise<TirionFixResult> {
  let last = await runTirionFixWithOmega(request);
  let retries = 0;
  while (last.exitClassification === "connection_lost" && retries < maxRetries) {
    retries += 1;
    const waitMs = 1500 * retries;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    last = await runTirionFixWithOmega(request);
  }
  return last;
}
