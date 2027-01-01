import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  parseJsonlText,
  unescapeDeep,
  normalizeNestedTranscripts,
  appendEventRecord,
  rebuildCaptureJson,
  loadQuestionCaptureRecords,
} from "../../hooks/response-jsonl-format-lib.mjs";
import { createTempWorkspace, cleanupWorkspace, record } from "./helpers/fixture.mjs";

describe("response-jsonl-format-lib", () => {
  it("parses single-line and multi-line JSONL", () => {
    const one = parseJsonlText('{"hook":"userPrompt","payload":{"text":"hi"}}');
    assert.deepEqual(one, [{ hook: "userPrompt", payload: { text: "hi" } }]);

    const many = parseJsonlText('{"a":1}\n{"a":2}\n');
    assert.equal(many.length, 2);
  });

  it("expands escaped newlines in nested strings", () => {
    const value = unescapeDeep("line1\\nline2");
    assert.equal(value, "line1\nline2");
  });

  it("normalizes nested transcript JSONL strings into arrays", () => {
    const transcript = '{"role":"assistant","text":"hello"}\n';
    const normalized = normalizeNestedTranscripts({ transcript });
    assert.ok(Array.isArray(normalized.transcript));
    assert.equal(normalized.transcript[0].role, "assistant");
  });

  it("appends events and rebuilds capture.json", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      const eventsPath = join(runDir, "C01-P01", "events.jsonl");
      const capturePath = join(runDir, "C01-P01", "capture.json");
      appendEventRecord(eventsPath, record("userPrompt", { text: "hello" }));
      appendEventRecord(eventsPath, record("afterAgentResponse", { text: "world" }));
      assert.equal(rebuildCaptureJson(eventsPath, capturePath), 2);
      assert.ok(existsSync(capturePath));
      const loaded = loadQuestionCaptureRecords(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(loaded.length, 2);
      assert.deepEqual(JSON.parse(readFileSync(capturePath, "utf8")).map((r) => r.hook), [
        "userPrompt",
        "afterAgentResponse",
      ]);
    } finally {
      cleanupWorkspace(root);
    }
  });
});
