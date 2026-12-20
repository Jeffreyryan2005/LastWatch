import { describe, expect, it } from "vitest";
import { extractTokensUsed, parseResultJson } from "../src/integrations/tirion.js";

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
});
