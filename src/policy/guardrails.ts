import type { LastWatchConfig } from "../config.js";

export interface DiffPolicyInput {
  readonly unifiedDiff: string;
  readonly filesChanged: string[];
  readonly totalDiffLines: number;
}

export interface PolicyCheckResult {
  readonly allowed: boolean;
  readonly violations: string[];
}

const SUPPRESSION_PATTERNS: ReadonlyArray<{ readonly label: string; readonly regex: RegExp }> = [
  { label: "NOSONAR suppression added", regex: /\bNOSONAR\b/u },
  { label: "eslint-disable suppression added", regex: /eslint-disable/u },
  { label: "@ts-ignore / @ts-nocheck / @ts-expect-error added", regex: /@ts-(?:ignore|nocheck|expect-error)\b/u }
];

const TEST_SKIP_PATTERNS: ReadonlyArray<{ readonly label: string; readonly regex: RegExp }> = [
  { label: "Skipped test added (.skip / xit / xdescribe)", regex: /\b(?:it|test|describe)\.skip\s*\(|\bx(?:it|describe|test)\s*\(/u },
  { label: "Focused test added (.only)", regex: /\b(?:it|test|describe)\.only\s*\(/u }
];

const SECRET_PATTERNS: ReadonlyArray<{ readonly label: string; readonly regex: RegExp }> = [
  { label: "Possible GitHub token committed", regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/u },
  { label: "Possible OpenAI/Anthropic key committed", regex: /\bsk-[A-Za-z0-9_-]{20,}\b/u },
  { label: "Possible AWS access key committed", regex: /\bAKIA[0-9A-Z]{16}\b/u },
  { label: "Possible Sonar token committed", regex: /\bsqp_[a-f0-9]{20,}\b/u }
];

const PROTECTED_FILES = [
  "sonar-project.properties",
  ".github/workflows/",
  ".env",
  "LICENSE"
];

function extractAddedLines(unifiedDiff: string): string[] {
  const added: string[] = [];
  for (const line of unifiedDiff.split(/\r?\n/u)) {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      added.push(line.slice(1));
    }
  }
  return added;
}

function checkPatterns(
  addedLines: string[],
  patterns: ReadonlyArray<{ readonly label: string; readonly regex: RegExp }>
): string[] {
  const found: string[] = [];
  for (const pattern of patterns) {
    if (addedLines.some((line) => pattern.regex.test(line))) {
      found.push(pattern.label);
    }
  }
  return found;
}

function checkProtectedFiles(filesChanged: string[]): string[] {
  const violations: string[] = [];
  for (const filePath of filesChanged) {
    const normalized = filePath.replaceAll("\\", "/");
    for (const protectedEntry of PROTECTED_FILES) {
      const hit = protectedEntry.endsWith("/")
        ? normalized.startsWith(protectedEntry)
        : normalized === protectedEntry || normalized.endsWith(`/${protectedEntry}`);
      if (hit) {
        violations.push(`Modified protected file: ${normalized}`);
      }
    }
  }
  return violations;
}

export function evaluatePatchPolicy(
  input: DiffPolicyInput,
  config: LastWatchConfig
): PolicyCheckResult {
  const violations: string[] = [];

  if (input.filesChanged.length === 0) {
    violations.push("Empty patch: no files were modified.");
  }

  if (input.filesChanged.length > config.budget.maxFilesChanged) {
    violations.push(
      `Changed ${input.filesChanged.length} files (limit: ${config.budget.maxFilesChanged}).`
    );
  }

  if (input.totalDiffLines > config.budget.maxDiffLines) {
    violations.push(
      `Diff has ${input.totalDiffLines} changed lines (limit: ${config.budget.maxDiffLines}).`
    );
  }

  violations.push(...checkProtectedFiles(input.filesChanged));

  const addedLines = extractAddedLines(input.unifiedDiff);
  if (config.policy.blockSuppressionComments) {
    violations.push(...checkPatterns(addedLines, SUPPRESSION_PATTERNS));
  }
  if (config.policy.blockTestSkipping) {
    violations.push(...checkPatterns(addedLines, TEST_SKIP_PATTERNS));
  }
  violations.push(...checkPatterns(addedLines, SECRET_PATTERNS));

  return {
    allowed: violations.length === 0,
    violations
  };
}
