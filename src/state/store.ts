import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ShiftEvent, ShiftState, WorkItem } from "../types.js";

export interface ShiftPaths {
  readonly runsDir: string;
  readonly stateFile: string;
  readonly eventLogFile: string;
  readonly latestLinkFile: string;
}

export function buildShiftPaths(runsDir: string, shiftId: string): ShiftPaths {
  const shiftDir = join(runsDir, shiftId);
  return {
    runsDir,
    stateFile: join(shiftDir, "state.json"),
    eventLogFile: join(shiftDir, "events.jsonl"),
    latestLinkFile: join(runsDir, "latest-shift.json")
  };
}

export function ensureParentDir(filePath: string): void {
  const parent = dirname(filePath);
  if (!existsSync(parent)) {
    mkdirSync(parent, { recursive: true });
  }
}

export function writeJsonAtomic(filePath: string, payload: unknown): void {
  ensureParentDir(filePath);
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  renameSync(tmpPath, filePath);
}

export class ShiftStore {
  public readonly paths: ShiftPaths;

  public constructor(runsDir: string, shiftId: string) {
    this.paths = buildShiftPaths(runsDir, shiftId);
  }

  public static loadLatestShiftId(runsDir: string): string | undefined {
    const pointer = join(runsDir, "latest-shift.json");
    if (!existsSync(pointer)) return undefined;
    const raw = JSON.parse(readFileSync(pointer, "utf8")) as { shiftId?: unknown };
    return typeof raw.shiftId === "string" && raw.shiftId.length > 0 ? raw.shiftId : undefined;
  }

  public loadState(): ShiftState | undefined {
    if (!existsSync(this.paths.stateFile)) return undefined;
    return JSON.parse(readFileSync(this.paths.stateFile, "utf8")) as ShiftState;
  }

  public saveState(state: ShiftState): void {
    const stamped: ShiftState = { ...state, updatedAt: new Date().toISOString() };
    writeJsonAtomic(this.paths.stateFile, stamped);
    writeJsonAtomic(this.paths.latestLinkFile, {
      shiftId: stamped.shiftId,
      status: stamped.status,
      updatedAt: stamped.updatedAt,
      eventLogFile: this.paths.eventLogFile,
      stateFile: this.paths.stateFile
    });
  }

  public appendEvent(event: ShiftEvent): void {
    ensureParentDir(this.paths.eventLogFile);
    appendFileSync(this.paths.eventLogFile, `${JSON.stringify(event)}\n`, "utf8");
  }

  public readEvents(): ShiftEvent[] {
    if (!existsSync(this.paths.eventLogFile)) return [];
    const text = readFileSync(this.paths.eventLogFile, "utf8");
    const events: ShiftEvent[] = [];
    for (const line of text.split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      events.push(JSON.parse(trimmed) as ShiftEvent);
    }
    return events;
  }

  public isStepComplete(state: ShiftState, stepKey: string): boolean {
    return Object.hasOwn(state.journal, stepKey);
  }

  public markStepComplete(state: ShiftState, stepKey: string, summary: string): void {
    state.journal[stepKey] = {
      completedAt: new Date().toISOString(),
      summary
    };
    this.saveState(state);
  }

  public upsertItem(state: ShiftState, item: WorkItem): void {
    const index = state.items.findIndex((existing) => existing.fingerprint === item.fingerprint);
    if (index === -1) {
      state.items.push(item);
    } else {
      state.items[index] = item;
    }
    this.saveState(state);
  }
}
