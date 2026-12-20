import { describe, expect, it } from "vitest";
import {
  buildWebhookPayload,
  renderHtmlReport,
  renderMarkdownReport
} from "../src/report/morning-report.js";
import type { ShiftEvent, ShiftState } from "../src/types.js";

const sampleState: ShiftState = {
  shiftId: "shift-demo-01",
  startedAt: "2026-12-20T18:00:00.000Z",
  updatedAt: "2026-12-21T02:00:00.000Z",
  finishedAt: "2026-12-21T02:00:00.000Z",
  status: "completed",
  targetRepo: "sample-repo",
  baseBranch: "main",
  cycleCount: 3,
  completedCycles: 3,
  baselineGate: {
    checkedAt: "2026-12-20T18:00:00.000Z",
    status: "OK",
    openIssues: 12,
    blockerCount: 0,
    criticalCount: 2,
    bugs: 3,
    vulnerabilities: 1,
    codeSmells: 8,
    conditions: []
  },
  latestGate: {
    checkedAt: "2026-12-21T02:00:00.000Z",
    status: "OK",
    openIssues: 9,
    blockerCount: 0,
    criticalCount: 0,
    bugs: 1,
    vulnerabilities: 0,
    codeSmells: 8,
    conditions: []
  },
  items: [
    {
      id: "sonar-abc",
      fingerprint: "sonar:S1:src/a.ts:12",
      kind: "sonar_issue",
      severity: "CRITICAL",
      title: "BUG: Unhandled promise rejection",
      riskScore: 95,
      evidence: { summary: "Missing catch handler in src/a.ts:12" },
      status: "pr_opened",
      lastCompletedStep: "steward",
      prUrl: "https://github.com/example/repo/pull/42",
      attempts: [
        {
          attempt: 1,
          startedAt: "2026-12-20T19:00:00.000Z",
          finishedAt: "2026-12-20T19:02:00.000Z",
          tirionSessionId: "sess-12345678",
          exitClassification: "success",
          diffLines: 14,
          filesChanged: ["src/a.ts"],
          policyViolations: [],
          testPassCount: 5,
          testRunCount: 5,
          qualityGateStatus: "OK",
          outcome: "passed",
          reason: "Passed 5/5 tests and SonarQube gate.",
          durationMs: 120_000
        }
      ],
      finalReason: "Opened draft PR #42 after 5/5 passing runs.",
      updatedAt: "2026-12-20T19:02:00.000Z"
    },
    {
      id: "flake-login",
      fingerprint: "flaky:login timeout",
      kind: "flaky_test",
      severity: "MAJOR",
      title: "Flaky test: <script>alert(1)</script>",
      riskScore: 80,
      evidence: { summary: "Failed 2/5 runs" },
      status: "reverted",
      lastCompletedStep: "steward",
      attempts: [
        {
          attempt: 1,
          startedAt: "2026-12-20T21:00:00.000Z",
          finishedAt: "2026-12-20T21:03:00.000Z",
          exitClassification: "success",
          diffLines: 8,
          filesChanged: ["test/login.test.ts"],
          policyViolations: ["Skipped test added (.skip / xit / xdescribe)"],
          testPassCount: 0,
          testRunCount: 0,
          outcome: "policy_blocked",
          reason: "Policy blocked .skip addition.",
          durationMs: 180_000
        }
      ],
      finalReason: "Refused patch that tried to silence the test with .skip.",
      updatedAt: "2026-12-20T21:03:00.000Z"
    }
  ],
  crashesRecovered: [
    {
      detectedAt: "2026-12-20T22:30:00.000Z",
      resumedItemId: "flake-login",
      resumedFromStep: "mechanic",
      skippedCompletedCount: 4
    }
  ],
  journal: {},
  totalTirionCalls: 2,
  totalTokensUsed: 4200
};

const sampleEvents: ShiftEvent[] = [
  {
    ts: "2026-12-20T18:00:00.000Z",
    shiftId: "shift-demo-01",
    cycle: 1,
    agent: "supervisor",
    kind: "shift.started",
    message: "Shift started"
  }
];

describe("Morning Report generation", () => {
  it("surfaces honest failures, Sonar delta, and crash recovery in Markdown", () => {
    const md = renderMarkdownReport(sampleState, sampleEvents);
    expect(md).toContain("12");
    expect(md).toContain("9");
    expect(md).toContain("Refused patch that tried to silence the test");
    expect(md).toContain("Crash Recovery Log");
  });

  it("escapes HTML safely and avoids marketing fluff", () => {
    const html = renderHtmlReport(sampleState, sampleEvents);
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("Pull-the-plug recovery verified");
    expect(html).toContain("What Went Wrong / Refused to Touch");
  });

  it("builds valid Discord and Slack webhook payloads", () => {
    expect(buildWebhookPayload(sampleState, "discord")).toHaveProperty("content");
    expect(buildWebhookPayload(sampleState, "slack")).toHaveProperty("text");
  });
});
