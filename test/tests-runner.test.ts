import { describe, expect, it } from "vitest";
import { buildFlakyWorkItems, extractFailedTestNames } from "../src/integrations/tests.js";

describe("test runner parsers", () => {
  it("extracts failing test names from vitest and node:test output", () => {
    const output = [
      "FAIL test/auth.test.ts > login timeout",
      "not ok 1 - handles expired token",
      "✓ passing test"
    ].join("\n");

    const failed = extractFailedTestNames(output);
    expect(failed).toContain("test/auth.test.ts > login timeout");
    expect(failed).toContain("handles expired token");
  });

  it("builds flaky work items with risk scores", () => {
    const items = buildFlakyWorkItems({
      totalRuns: 5,
      passedRuns: 3,
      failedRuns: 2,
      rounds: [],
      flakyTests: [
        { testName: "auth timeout", failCount: 2, passCount: 3, failureRate: 0.4 }
      ],
      deterministicFailures: []
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.severity).toBe("CRITICAL");
    expect(items[0]?.kind).toBe("flaky_test");
  });
});
