import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  collectWorkingDiff,
  createWorktree,
  removeWorktree,
  resetHardClean
} from "../src/integrations/git-worktree.js";

const tempDirs: string[] = [];

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "lw-wt-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "t@lastwatch.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "ignore" });
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n", "utf8");
  writeFileSync(join(dir, "a.js"), "export const a = 1;\n", "utf8");
  mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(dir, "node_modules", "pkg", "index.js"), "module.exports = 1;\n", "utf8");
  execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe("git-worktree lifecycle", () => {
  it("links node_modules junction, collects diff, resets, and removes safely without touching parent node_modules", () => {
    const repo = makeRepo();
    const wtRoot = join(repo, ".lastwatch", "worktrees");
    const wt = createWorktree(repo, "main", "lastwatch/wt-test", wtRoot);

    expect(existsSync(join(wt, "node_modules", "pkg", "index.js"))).toBe(true);

    writeFileSync(join(wt, "a.js"), "export const a = 2;\n", "utf8");
    const diff = collectWorkingDiff(wt);
    expect(diff.filesChanged).toEqual(["a.js"]);
    expect(diff.totalDiffLines).toBeGreaterThanOrEqual(2);

    resetHardClean(wt);
    expect(collectWorkingDiff(wt).filesChanged).toEqual([]);

    removeWorktree(repo, wt);
    expect(existsSync(join(repo, "node_modules", "pkg", "index.js"))).toBe(true);
  });
});
