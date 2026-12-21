import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";

export interface GitDiffSummary {
  readonly filesChanged: string[];
  readonly totalDiffLines: number;
  readonly unifiedDiff: string;
}

function git(repoPath: string, args: string[]): string {
  const gitPath = process.platform === "win32" ? "C:\\Program Files\\Git\\cmd\\git.exe" : "/usr/bin/git";
  return execFileSync(gitPath, args, {
    cwd: repoPath,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 10 * 1024 * 1024
  }).trimEnd();
}

export function getCurrentCommitSha(repoPath: string): string {
  return git(repoPath, ["rev-parse", "HEAD"]).trim();
}

export function isGitRepo(repoPath: string): boolean {
  try {
    return git(repoPath, ["rev-parse", "--is-inside-work-tree"]).trim() === "true";
  } catch {
    return false;
  }
}

export function createWorktree(
  repoPath: string,
  baseBranch: string,
  branchName: string,
  worktreeRoot: string
): string {
  const safeName = branchName.replaceAll(/[^a-zA-Z0-9._-]/gu, "-");
  const worktreePath = resolve(join(worktreeRoot, safeName));
  if (!existsSync(worktreeRoot)) {
    mkdirSync(worktreeRoot, { recursive: true });
  }
  if (existsSync(worktreePath)) {
    removeWorktree(repoPath, worktreePath);
  }
  try {
    git(repoPath, ["worktree", "prune"]);
  } catch {
    // Nothing to prune.
  }
  git(repoPath, ["worktree", "add", "-B", branchName, worktreePath, baseBranch]);
  const parentModules = join(repoPath, "node_modules");
  const childModules = join(worktreePath, "node_modules");
  if (existsSync(parentModules) && !existsSync(childModules)) {
    symlinkSync(parentModules, childModules, "junction");
  }
  return worktreePath;
}

function unlinkNodeModulesJunction(worktreePath: string): void {
  const childModules = join(worktreePath, "node_modules");
  try {
    if (lstatSync(childModules).isSymbolicLink()) {
      unlinkSync(childModules);
    }
  } catch {
    // Not present or not a symlink.
  }
}

export function removeWorktree(repoPath: string, worktreePath: string): void {
  unlinkNodeModulesJunction(worktreePath);
  try {
    git(repoPath, ["worktree", "remove", "--force", worktreePath]);
  } catch {
    if (existsSync(worktreePath)) {
      rmSync(worktreePath, { recursive: true, force: true });
    }
    try {
      git(repoPath, ["worktree", "prune"]);
    } catch {
      // Nothing to prune.
    }
  }
}

export function collectWorkingDiff(worktreePath: string): GitDiffSummary {
  const statusLines = git(worktreePath, ["status", "--porcelain"])
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0);
  const filesChanged = statusLines
    .map((line) => line.slice(3).trim())
    .filter((filePath) => filePath !== "node_modules" && !filePath.startsWith("node_modules/"));
  const unifiedDiff = git(worktreePath, ["diff", "HEAD"]);
  let totalDiffLines = 0;
  for (const line of unifiedDiff.split(/\r?\n/u)) {
    if (
      (line.startsWith("+") && !line.startsWith("+++")) ||
      (line.startsWith("-") && !line.startsWith("---"))
    ) {
      totalDiffLines += 1;
    }
  }
  return { filesChanged, totalDiffLines, unifiedDiff };
}

export function commitAllChanges(worktreePath: string, message: string): string {
  git(worktreePath, ["add", "-A"]);
  git(worktreePath, ["commit", "-m", message]);
  return getCurrentCommitSha(worktreePath);
}

export function resetHardClean(worktreePath: string): void {
  git(worktreePath, ["reset", "--hard", "HEAD"]);
  git(worktreePath, ["clean", "-fd"]);
}

export function pushBranch(worktreePath: string, branchName: string): void {
  git(worktreePath, ["push", "--set-upstream", "origin", branchName, "--force-with-lease"]);
}
