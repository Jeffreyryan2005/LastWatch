import { spawnSync } from "node:child_process";
import type { EnvConfig } from "../config.js";

export interface SonarScanResult {
  readonly ran: boolean;
  readonly method: "sonar-scanner" | "docker" | "skipped";
  readonly exitCode: number | null;
  readonly detail: string;
}

export interface ScannerCommandSpec {
  readonly method: "sonar-scanner" | "docker";
  readonly command: string;
  readonly args: string[];
}

function hasBinary(command: string): boolean {
  const probe = spawnSync(command, ["--version"], { encoding: "utf8", timeout: 8_000 });
  return !probe.error && probe.status === 0;
}

export function buildScannerCommand(
  worktreePath: string,
  branchName: string,
  env: EnvConfig,
  hasLocalScanner: boolean,
  hasDocker: boolean
): ScannerCommandSpec | undefined {
  if (!env.sonarToken || !env.sonarProjectKey) return undefined;

  const baseProperties = [
    `-Dsonar.projectKey=${env.sonarProjectKey}`,
    ...(env.sonarOrganization ? [`-Dsonar.organization=${env.sonarOrganization}`] : []),
    `-Dsonar.host.url=${env.sonarHostUrl}`,
    `-Dsonar.branch.name=${branchName}`,
    "-Dsonar.scm.disabled=true",
    "-Dsonar.exclusions=node_modules/**,dist/**,runs/**,fixtures/**,.lastwatch/**",
    "-Dsonar.qualitygate.wait=true"
  ];

  if (hasLocalScanner) {
    return {
      method: "sonar-scanner",
      command: "sonar-scanner",
      args: baseProperties
    };
  }

  if (hasDocker) {
    return {
      method: "docker",
      command: "docker",
      args: [
        "run",
        "--rm",
        "-e",
        `SONAR_TOKEN=${env.sonarToken}`,
        "-e",
        `SONAR_HOST_URL=${env.sonarHostUrl}`,
        "-v",
        "lastwatch-sonar-cache:/opt/sonar-scanner/.sonar/cache",
        "-v",
        `${worktreePath}:/usr/src`,
        "sonarsource/sonar-scanner-cli:latest",
        ...baseProperties
      ]
    };
  }

  return undefined;
}

/**
 * Runs a real SonarQube scan against the isolated candidate worktree branch
 * using local sonar-scanner if installed, otherwise Docker. Waits for the
 * remote quality gate when SONAR_TOKEN and SONAR_PROJECT_KEY are set.
 */
export function scanCandidateWorktree(
  worktreePath: string,
  branchName: string,
  env: EnvConfig
): SonarScanResult {
  if (!env.sonarToken || !env.sonarProjectKey) {
    return {
      ran: false,
      method: "skipped",
      exitCode: null,
      detail: "SONAR_TOKEN or SONAR_PROJECT_KEY not set; skipped active branch scan."
    };
  }

  const spec = buildScannerCommand(
    worktreePath,
    branchName,
    env,
    hasBinary("sonar-scanner"),
    hasBinary("docker")
  );

  if (!spec) {
    return {
      ran: false,
      method: "skipped",
      exitCode: null,
      detail: "Neither sonar-scanner nor docker is available locally."
    };
  }

  const run = spawnSync(spec.command, spec.args, {
    cwd: worktreePath,
    encoding: "utf8",
    timeout: 480_000,
    env: {
      ...process.env,
      SONAR_TOKEN: env.sonarToken,
      SONAR_HOST_URL: env.sonarHostUrl
    }
  });

  if (run.error) {
    return {
      ran: false,
      method: spec.method,
      exitCode: null,
      detail: `Failed to start ${spec.method}: ${run.error.message}`
    };
  }

  const tail = `${run.stdout ?? ""}\n${run.stderr ?? ""}`.trim().slice(-320);
  return {
    ran: true,
    method: spec.method,
    exitCode: run.status,
    detail:
      run.status === 0
        ? `SonarQube branch scan (${spec.method}) passed quality gate.`
        : `SonarQube branch scan (${spec.method}) exited ${String(run.status)}: ${tail}`
  };
}
