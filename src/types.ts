export type WorkItemKind = "flaky_test" | "sonar_issue" | "dependency_vuln";

export type WorkItemStatus =
  | "pending"
  | "triaged"
  | "fixing"
  | "verifying"
  | "pr_opened"
  | "fixed_local"
  | "quarantined"
  | "reverted"
  | "escalated"
  | "skipped";

export type Severity = "BLOCKER" | "CRITICAL" | "MAJOR" | "MINOR" | "INFO";

export type TirionExitClassification =
  | "success"
  | "incomplete"
  | "cancelled"
  | "permission_fail"
  | "connection_lost"
  | "error";

export interface WorkItemEvidence {
  readonly filePath?: string;
  readonly line?: number;
  readonly rule?: string;
  readonly sonarKey?: string;
  readonly testName?: string;
  readonly failureRate?: number;
  readonly advisoryId?: string;
  readonly packageName?: string;
  readonly summary: string;
}

export interface AttemptRecord {
  readonly attempt: number;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly tirionSessionId?: string;
  readonly exitClassification: TirionExitClassification;
  readonly diffLines: number;
  readonly filesChanged: string[];
  readonly diffPreview?: string;
  readonly policyViolations: string[];
  readonly testPassCount: number;
  readonly testRunCount: number;
  readonly qualityGateStatus?: "OK" | "ERROR" | "WARN" | "SKIPPED" | "PR_PENDING";
  readonly outcome: "passed" | "policy_blocked" | "tests_failed" | "gate_failed" | "tirion_failed";
  readonly reason: string;
  readonly tokensUsed?: number;
  readonly durationMs: number;
}

export interface WorkItem {
  readonly id: string;
  readonly fingerprint: string;
  readonly kind: WorkItemKind;
  readonly severity: Severity;
  readonly title: string;
  readonly riskScore: number;
  readonly evidence: WorkItemEvidence;
  status: WorkItemStatus;
  lastCompletedStep: string;
  branchName?: string;
  commitSha?: string;
  prUrl?: string;
  issueUrl?: string;
  attempts: AttemptRecord[];
  finalReason?: string;
  updatedAt: string;
}

export interface QualityGateSnapshot {
  readonly checkedAt: string;
  readonly status: "OK" | "ERROR" | "WARN" | "UNCONFIGURED";
  readonly openIssues: number;
  readonly blockerCount: number;
  readonly criticalCount: number;
  readonly bugs: number;
  readonly vulnerabilities: number;
  readonly codeSmells: number;
  readonly conditions: Array<{
    readonly metricKey: string;
    readonly status: string;
    readonly actualValue?: string;
    readonly errorThreshold?: string;
  }>;
}

export interface ShiftCrashRecord {
  readonly detectedAt: string;
  readonly resumedItemId?: string;
  readonly resumedFromStep: string;
  readonly skippedCompletedCount: number;
}

export interface ShiftState {
  readonly shiftId: string;
  readonly startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  status: "running" | "completed" | "failed" | "interrupted";
  readonly targetRepo: string;
  readonly baseBranch: string;
  cycleCount: number;
  completedCycles: number;
  baselineGate?: QualityGateSnapshot;
  latestGate?: QualityGateSnapshot;
  items: WorkItem[];
  crashesRecovered: ShiftCrashRecord[];
  journal: Record<string, { readonly completedAt: string; readonly summary: string }>;
  totalTirionCalls: number;
  totalTokensUsed: number;
}

export type ShiftEventKind =
  | "shift.started"
  | "shift.resumed"
  | "shift.completed"
  | "shift.cycle_started"
  | "shift.cycle_completed"
  | "scout.completed"
  | "triage.completed"
  | "mechanic.started"
  | "mechanic.finished"
  | "policy.checked"
  | "gatekeeper.tests_finished"
  | "gatekeeper.sonar_checked"
  | "steward.pr_opened"
  | "steward.quarantined"
  | "item.reverted"
  | "item.escalated"
  | "item.skipped"
  | "report.generated"
  | "error";

export interface ShiftEvent {
  readonly ts: string;
  readonly shiftId: string;
  readonly cycle: number;
  readonly agent: "supervisor" | "scout" | "triage" | "mechanic" | "gatekeeper" | "steward";
  readonly kind: ShiftEventKind;
  readonly itemId?: string;
  readonly message: string;
  readonly data?: Record<string, unknown>;
}
