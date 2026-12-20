import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ShiftMemory } from "../src/state/memory.js";
import { ShiftStore } from "../src/state/store.js";
import type { ShiftState } from "../src/types.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lastwatch-store-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("ShiftStore and ShiftMemory", () => {
  it("persists state atomically, records journal entries, and replays events", () => {
    const dir = makeTempDir();
    const store = new ShiftStore(dir, "shift-test-1");
    const state: ShiftState = {
      shiftId: "shift-test-1",
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: "running",
      targetRepo: dir,
      baseBranch: "main",
      cycleCount: 1,
      completedCycles: 0,
      items: [],
      crashesRecovered: [],
      journal: {},
      totalTirionCalls: 0,
      totalTokensUsed: 0
    };

    store.saveState(state);
    store.markStepComplete(state, "cycle:1:scout", "Found 2 items");
    store.appendEvent({
      ts: new Date().toISOString(),
      shiftId: state.shiftId,
      cycle: 1,
      agent: "scout",
      kind: "scout.completed",
      message: "Found 2 items"
    });

    expect(ShiftStore.loadLatestShiftId(dir)).toBe("shift-test-1");
    const loaded = store.loadState();
    expect(loaded).toBeDefined();
    expect(store.isStepComplete(loaded!, "cycle:1:scout")).toBe(true);
    expect(store.readEvents()).toHaveLength(1);
  });

  it("skips recently rejected and already-fixed items in ShiftMemory", () => {
    const dir = makeTempDir();
    const memory = new ShiftMemory(dir);
    memory.record({
      fingerprint: "sonar:S1234:src/a.ts:10",
      outcome: "rejected",
      reason: "Policy blocked NOSONAR",
      recordedAt: new Date().toISOString(),
      attempts: 1
    });
    memory.record({
      fingerprint: "sonar:S5678:src/b.ts:4",
      outcome: "fixed",
      reason: "Merged",
      recordedAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
      attempts: 1
    });

    const reloaded = new ShiftMemory(dir);
    expect(reloaded.shouldSkip("sonar:S1234:src/a.ts:10", 24)).toBe(true);
    expect(reloaded.shouldSkip("sonar:S5678:src/b.ts:4", 24)).toBe(true);
    expect(reloaded.shouldSkip("sonar:unknown", 24)).toBe(false);
  });
});
