import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const ConfigSchema = z.object({
  target: z.object({
    repoPath: z.string().min(1).default("."),
    baseBranch: z.string().min(1).default("main"),
    branchPrefix: z.string().min(1).default("lastwatch/"),
    testCommand: z.string().min(1).default("npm test"),
    flakeProbeRuns: z.number().int().min(1).max(20).default(5),
    verifyPassRuns: z.number().int().min(1).max(20).default(5)
  }),
  schedule: z.object({
    shiftDurationHours: z.number().positive().max(48).default(8),
    cycleIntervalMinutes: z.number().positive().max(240).default(20),
    maxConcurrentFixes: z.number().int().min(1).max(4).default(1)
  }),
  budget: z.object({
    maxFixesPerShift: z.number().int().min(1).max(50).default(6),
    maxAttemptsPerItem: z.number().int().min(1).max(5).default(2),
    maxDiffLines: z.number().int().min(10).max(1000).default(120),
    maxFilesChanged: z.number().int().min(1).max(25).default(5),
    tirionTimeoutMs: z.number().int().min(5000).max(1_800_000).default(300_000)
  }),
  policy: z.object({
    allowedSeverities: z
      .array(z.enum(["BLOCKER", "CRITICAL", "MAJOR", "MINOR", "INFO"]))
      .default(["BLOCKER", "CRITICAL", "MAJOR", "MINOR"]),
    allowedTypes: z
      .array(z.enum(["BUG", "VULNERABILITY", "CODE_SMELL"]))
      .default(["BUG", "VULNERABILITY", "CODE_SMELL"]),
    blockSuppressionComments: z.boolean().default(true),
    blockTestSkipping: z.boolean().default(true),
    openPullRequests: z.boolean().default(false),
    requirePassingQualityGate: z.boolean().default(true)
  }),
  report: z.object({
    outputDir: z.string().min(1).default("runs/latest-report"),
    webhookFormat: z.enum(["discord", "slack"]).default("discord"),
    timezone: z.string().min(1).default("Asia/Kolkata")
  })
});

export type LastWatchConfig = z.infer<typeof ConfigSchema>;

export interface EnvConfig {
  readonly omegaModel: string;
  readonly tirionBin: string;
  readonly sonarHostUrl: string;
  readonly sonarToken: string | undefined;
  readonly sonarOrganization: string | undefined;
  readonly sonarProjectKey: string | undefined;
  readonly githubToken: string | undefined;
  readonly targetRepoOwner: string | undefined;
  readonly targetRepoName: string | undefined;
  readonly morningReportWebhookUrl: string | undefined;
  readonly runsDir: string;
}

export function loadDotEnv(filePath = resolve(".env")): void {
  if (!existsSync(filePath)) return;
  const content = readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const sep = line.indexOf("=");
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim();
    let value = line.slice(sep + 1).trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

export function loadConfig(configPath?: string): LastWatchConfig {
  const candidates = configPath
    ? [resolve(configPath)]
    : [resolve("lastwatch.config.json"), resolve("lastwatch.config.example.json")];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      const parsed: unknown = JSON.parse(readFileSync(candidate, "utf8"));
      return ConfigSchema.parse(parsed);
    }
  }

  return ConfigSchema.parse({
    target: {},
    schedule: {},
    budget: {},
    policy: {},
    report: {}
  });
}

function optionalEnv(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw && raw.length > 0 ? raw : undefined;
}

function resolveDefaultTirionBin(): string {
  const configured = optionalEnv("TIRION_BIN");
  if (configured) return configured;
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    const candidate = resolve(process.env.LOCALAPPDATA, "Programs", "tirion", "tirion.exe");
    if (existsSync(candidate)) return candidate;
  }
  return "tirion";
}

export function loadEnvConfig(): EnvConfig {
  loadDotEnv();
  const sonarHostUrl = optionalEnv("SONAR_HOST_URL") ?? "https://sonarcloud.io";
  let end = sonarHostUrl.length;
  while (sonarHostUrl[end - 1] === "/") end--;
  return {
    omegaModel: optionalEnv("OMEGA_MODEL") ?? "openai:gpt-4.1-mini",
    tirionBin: resolveDefaultTirionBin(),
    sonarHostUrl: sonarHostUrl.slice(0, end),
    sonarToken: optionalEnv("SONAR_TOKEN"),
    sonarOrganization: optionalEnv("SONAR_ORGANIZATION"),
    sonarProjectKey: optionalEnv("SONAR_PROJECT_KEY"),
    githubToken: optionalEnv("GITHUB_TOKEN"),
    targetRepoOwner: optionalEnv("TARGET_REPO_OWNER"),
    targetRepoName: optionalEnv("TARGET_REPO_NAME"),
    morningReportWebhookUrl: optionalEnv("MORNING_REPORT_WEBHOOK_URL"),
    runsDir: resolve(optionalEnv("LASTWATCH_RUNS_DIR") ?? "runs")
  };
}
