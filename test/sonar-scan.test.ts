import { describe, expect, it } from "vitest";
import type { EnvConfig } from "../src/config.js";
import { buildScannerCommand } from "../src/integrations/sonar-scan.js";

const baseEnv: EnvConfig = {
  omegaModel: "openai:gpt-4.1-mini",
  tirionBin: "tirion",
  sonarHostUrl: "https://sonarcloud.io",
  sonarToken: "test-token",
  sonarOrganization: "acme-org",
  sonarProjectKey: "acme-org_lastwatch",
  githubToken: undefined,
  targetRepoOwner: undefined,
  targetRepoName: undefined,
  morningReportWebhookUrl: undefined,
  runsDir: "runs"
};

describe("buildScannerCommand", () => {
  it("prefers local sonar-scanner when installed", () => {
    const spec = buildScannerCommand("/repo", "lastwatch/item-1", baseEnv, true, true);
    expect(spec?.method).toBe("sonar-scanner");
    expect(spec?.args).toContain("-Dsonar.qualitygate.wait=true");
    expect(spec?.args).toContain("-Dsonar.branch.name=lastwatch/item-1");
  });

  it("falls back to Docker sonar-scanner-cli when local binary is absent", () => {
    const spec = buildScannerCommand("/repo", "lastwatch/item-2", baseEnv, false, true);
    expect(spec?.method).toBe("docker");
    expect(spec?.command).toBe("docker");
    expect(spec?.args).toContain("sonarsource/sonar-scanner-cli:latest");
  });

  it("returns undefined when Sonar credentials are missing or no runner exists", () => {
    expect(buildScannerCommand("/repo", "b", { ...baseEnv, sonarToken: undefined }, true, true)).toBeUndefined();
    expect(buildScannerCommand("/repo", "b", baseEnv, false, false)).toBeUndefined();
  });
});
