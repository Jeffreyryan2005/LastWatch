import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "./store.js";

export interface MemoryLesson {
  readonly fingerprint: string;
  readonly outcome: "rejected" | "fixed" | "quarantined";
  readonly reason: string;
  readonly recordedAt: string;
  readonly attempts: number;
}

/**
 * Lightweight persistent memory store backed by JSON on disk alongside
 * Omega's runtime memory hooks so subsequent cycles never repeat a fix
 * pattern that already failed policy or regression checks.
 */
export class ShiftMemory {
  private readonly filePath: string;
  private lessons: Record<string, MemoryLesson>;

  public constructor(runsDir: string) {
    this.filePath = join(runsDir, "memory-lessons.json");
    this.lessons = this.load();
  }

  private load(): Record<string, MemoryLesson> {
    if (!existsSync(this.filePath)) return {};
    return JSON.parse(readFileSync(this.filePath, "utf8")) as Record<string, MemoryLesson>;
  }

  public get(fingerprint: string): MemoryLesson | undefined {
    return this.lessons[fingerprint];
  }

  public shouldSkip(fingerprint: string, cooldownHours = 24): boolean {
    const lesson = this.lessons[fingerprint];
    if (!lesson) return false;
    if (lesson.outcome === "fixed") return true;
    const ageMs = Date.now() - Date.parse(lesson.recordedAt);
    return ageMs < cooldownHours * 3_600_000;
  }

  public record(lesson: MemoryLesson): void {
    this.lessons[lesson.fingerprint] = lesson;
    writeJsonAtomic(this.filePath, this.lessons);
  }

  public list(): MemoryLesson[] {
    return Object.values(this.lessons).sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
  }
}
