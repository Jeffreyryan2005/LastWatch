import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadDotEnv, loadEnvConfig } from "../src/config.js";
import { SonarClient } from "../src/integrations/sonar.js";
import { loadConfig } from "../src/config.js";

const tempDirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SONAR_HOST_URL;
  delete process.env.LW_TEST_DOTENV;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("loadEnvConfig and loadDotEnv", () => {
  it("strips trailing slashes from SONAR_HOST_URL without regex backtracking", () => {
    process.env.SONAR_HOST_URL = "https://sonarcloud.io///";
    const env = loadEnvConfig();
    expect(env.sonarHostUrl).toBe("https://sonarcloud.io");
  });

  it("loads quoted values from a .env file", () => {
    const dir = mkdtempSync(join(tmpdir(), "lw-env-"));
    tempDirs.push(dir);
    const envFile = join(dir, ".env");
    writeFileSync(envFile, "# comment\nLW_TEST_DOTENV=\"hello\"\n", "utf8");
    loadDotEnv(envFile);
    expect(process.env.LW_TEST_DOTENV).toBe("hello");
  });
});

describe("SonarClient", () => {
  it("deduplicates repeated rule hits in the same file", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        total: 3,
        issues: [
          { key: "k1", rule: "javascript:S4036", severity: "MINOR", component: "proj:scripts/a.mjs", line: 10, message: "PATH", type: "VULNERABILITY" },
          { key: "k2", rule: "javascript:S4036", severity: "MINOR", component: "proj:scripts/a.mjs", line: 12, message: "PATH", type: "VULNERABILITY" },
          { key: "k3", rule: "typescript:S8786", severity: "MAJOR", component: "proj:src/b.ts", line: 4, message: "Regex", type: "CODE_SMELL" }
        ]
      })
    }));
    vi.stubGlobal("fetch", fetchMock);

    const client = new SonarClient({
      omegaModel: "openai:gpt-4.1-mini",
      tirionBin: "tirion",
      sonarHostUrl: "https://sonarcloud.io",
      sonarToken: "tok",
      sonarOrganization: "org",
      sonarProjectKey: "proj",
      githubToken: undefined,
      targetRepoOwner: undefined,
      targetRepoName: undefined,
      morningReportWebhookUrl: undefined,
      runsDir: "runs"
    });

    const items = await client.fetchActionableIssues(loadConfig(), "main");
    expect(items).toHaveLength(2);
    expect(items[0]?.id).toBe("sonar-k1");
    expect(items[1]?.id).toBe("sonar-k3");
    expect(items[0]?.fingerprint).toBe("sonar:javascript:S4036:scripts/a.mjs");
  });

  it("returns UNCONFIGURED quality gate when projectKey is missing", async () => {
    const client = new SonarClient({
      omegaModel: "openai:gpt-4.1-mini",
      tirionBin: "tirion",
      sonarHostUrl: "https://sonarcloud.io",
      sonarToken: undefined,
      sonarOrganization: undefined,
      sonarProjectKey: undefined,
      githubToken: undefined,
      targetRepoOwner: undefined,
      targetRepoName: undefined,
      morningReportWebhookUrl: undefined,
      runsDir: "runs"
    });
    const gate = await client.fetchQualityGate("main");
    expect(gate.status).toBe("UNCONFIGURED");
  });
});
