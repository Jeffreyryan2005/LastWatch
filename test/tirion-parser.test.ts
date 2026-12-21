import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildTirionPrompt,
  extractTokensUsed,
  parseResultJson,
  runTirionWithRetry
} from "../src/integrations/tirion.js";

describe("Tirion result-json parsing", () => {
  it("parses Tirion 0.5 result-json line including nested route objects", () => {
    const stdout = [
      "tirion: session sess_d33c3f0e8b6db736",
      JSON.stringify({
        schema_version: 1,
        session_id: "sess_d33c3f0e8b6db736",
        exit_code: 0,
        exit_classification: "success",
        final_text: "Fixed add() cleanly.",
        effective_model: "gpt-6.3-astra",
        memory_extraction_route: { provider: "openai_codex", model: "gpt-6-luna" },
        usage: {
          turn: { input_tokens: 9777, output_tokens: 5 },
          session: { input_tokens: 9777, output_tokens: 5 }
        }
      }),
      "tirion: completed in 2s"
    ].join("\n");

    const parsed = parseResultJson(stdout);
    expect(parsed?.session_id).toBe("sess_d33c3f0e8b6db736");
    expect(parsed?.exit_classification).toBe("success");
    expect(parsed?.final_text).toBe("Fixed add() cleanly.");
    expect(extractTokensUsed(parsed)).toBe(9782);
  });

  it("returns undefined for non-JSON output", () => {
    expect(parseResultJson("plain log output")).toBeUndefined();
    expect(extractTokensUsed(undefined)).toBeUndefined();
  });

  it("builds strict Tirion prompts including file, rule, and previous failure reason", () => {
    const prompt = buildTirionPrompt(
      {
        id: "item-1",
        fingerprint: "sonar:S1:src/a.ts",
        kind: "sonar_issue",
        severity: "CRITICAL",
        title: "BUG: example",
        riskScore: 95,
        evidence: { filePath: "src/a.ts", line: 12, rule: "typescript:S1", summary: "Fix null check" },
        status: "fixing",
        lastCompletedStep: "triaged",
        attempts: [],
        updatedAt: new Date().toISOString()
      },
      2,
      "Policy blocked NOSONAR"
    );
    expect(prompt).toContain("src/a.ts:12");
    expect(prompt).toContain("typescript:S1");
    expect(prompt).toContain("Policy blocked NOSONAR");
    expect(prompt).toContain("Never add NOSONAR");
  });

  it.skipIf(process.platform === "win32")(
    "supervises two sequential fake CLI runs through one reused SubagentSupervisor",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "lw-tirion-sup-"));
      try {
        const fakeBin = join(dir, "fake-tirion.sh");
        const script =
          '#!/bin/sh\necho \'{"session_id":"sess_fake1","exit_classification":"success","final_text":"OK","usage":{"turn":{"input_tokens":10,"output_tokens":5}}}\'\n';
        writeFileSync(fakeBin, script, { encoding: "utf8", mode: 0o755 });

      const baseItem = {
        id: "sup-1",
        fingerprint: "sup:1",
        kind: "sonar_issue" as const,
        severity: "MINOR" as const,
        title: "fake",
        riskScore: 10,
        evidence: { summary: "fake run" },
        status: "fixing" as const,
        lastCompletedStep: "triaged",
        attempts: [],
        updatedAt: new Date().toISOString()
      };

      const first = await runTirionWithRetry({
        worktreePath: dir,
        item: baseItem,
        attempt: 1,
        timeoutMs: 15_000,
        tirionBin: fakeBin,
        runsDir: dir
      });
      const second = await runTirionWithRetry({
        worktreePath: dir,
        item: { ...baseItem, id: "sup-2" },
        attempt: 1,
        timeoutMs: 15_000,
        tirionBin: fakeBin,
        runsDir: dir
      });

      expect(first.exitClassification).toBe("success");
      expect(first.sessionId).toBe("sess_fake1");
      expect(first.tokensUsed).toBe(15);
      expect(second.exitClassification).toBe("success");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
  );
});
