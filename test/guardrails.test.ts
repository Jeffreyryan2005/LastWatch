import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { evaluatePatchPolicy } from "../src/policy/guardrails.js";

const config = loadConfig();

describe("evaluatePatchPolicy", () => {
  it("allows a small clean patch", () => {
    const result = evaluatePatchPolicy(
      {
        filesChanged: ["src/math.ts"],
        totalDiffLines: 6,
        unifiedDiff: [
          "diff --git a/src/math.ts b/src/math.ts",
          "--- a/src/math.ts",
          "+++ b/src/math.ts",
          "-export const add = (a: number, b: number) => a - b;",
          "+export const add = (a: number, b: number) => a + b;"
        ].join("\n")
      },
      config
    );
    expect(result.allowed).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it("blocks NOSONAR, eslint-disable, @ts-ignore, and skipped tests", () => {
    const result = evaluatePatchPolicy(
      {
        filesChanged: ["src/a.ts", "test/a.test.ts"],
        totalDiffLines: 10,
        unifiedDiff: [
          "+++ b/src/a.ts",
          "+// NOSONAR",
          "+// eslint-disable-next-line no-console",
          "+// @ts-ignore",
          "+it.skip('flaky', () => {});"
        ].join("\n")
      },
      config
    );
    expect(result.allowed).toBe(false);
    expect(result.violations.some((v) => v.includes("NOSONAR"))).toBe(true);
    expect(result.violations.some((v) => v.includes("eslint-disable"))).toBe(true);
    expect(result.violations.some((v) => v.includes("@ts-ignore"))).toBe(true);
    expect(result.violations.some((v) => v.includes(".skip"))).toBe(true);
  });

  it("blocks protected files and secret patterns", () => {
    const result = evaluatePatchPolicy(
      {
        filesChanged: ["sonar-project.properties", ".github/workflows/ci.yml", "src/cfg.ts"],
        totalDiffLines: 12,
        unifiedDiff: [
          "+++ b/src/cfg.ts",
          "+const token = 'ghp_1234567890abcdefghijklmnop';"
        ].join("\n")
      },
      config
    );
    expect(result.allowed).toBe(false);
    expect(result.violations.some((v) => v.includes("sonar-project.properties"))).toBe(true);
    expect(result.violations.some((v) => v.includes(".github/workflows/"))).toBe(true);
    expect(result.violations.some((v) => v.includes("GitHub token"))).toBe(true);
  });

  it("blocks empty patches and patches over diff/file budget", () => {
    const empty = evaluatePatchPolicy({ filesChanged: [], totalDiffLines: 0, unifiedDiff: "" }, config);
    expect(empty.allowed).toBe(false);

    const oversized = evaluatePatchPolicy(
      {
        filesChanged: ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"],
        totalDiffLines: config.budget.maxDiffLines + 1,
        unifiedDiff: "+const x = 1;"
      },
      config
    );
    expect(oversized.allowed).toBe(false);
    expect(oversized.violations.length).toBeGreaterThanOrEqual(2);
  });
});
