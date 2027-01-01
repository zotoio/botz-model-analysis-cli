import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  extractAdjudicationText,
  assessQuestionCapture,
  isCaptureComplete,
  needsRetry,
  summarizeCaptureHealth,
} from "../../hooks/capture-complete-lib.mjs";
import {
  createTempWorkspace,
  writeQuestionCapture,
  cleanupWorkspace,
  record,
} from "./helpers/fixture.mjs";

describe("capture-complete-lib", () => {
  it("prefers subagentStop transcript over afterAgentThought", () => {
    const transcript =
      '{"role":"assistant","message":{"content":[{"type":"text","text":"This is the final adjudicable assistant response for scoring."}]}}\n';
    const result = extractAdjudicationText([
      record("userPrompt", { text: "prompt" }),
      record("afterAgentThought", { text: "Still thinking about the repo layout." }),
      record("subagentStop", { transcript }),
    ]);
    assert.equal(result.response_source, "subagentStop");
    assert.equal(result.capture_complete, true);
    assert.equal(result.completion_path, "native");
    assert.match(result.text, /final adjudicable assistant response/);
  });

  it("falls back to afterAgentResponse when subagentStop is absent", () => {
    const result = extractAdjudicationText([
      record("afterAgentThought", { text: "meta narration only here" }),
      record("afterAgentResponse", {
        text: "Here is the user-facing answer with enough substance to score.",
      }),
    ]);
    assert.equal(result.response_source, "afterAgentResponse");
    assert.equal(result.capture_complete, true);
  });

  it("marks thought-only captures incomplete", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [
        record("userPrompt", { text: "Do the thing" }),
        record("afterAgentThought", {
          text: "Searching the repository for relevant files now.",
        }),
      ]);
      const assessment = assessQuestionCapture(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(assessment.capture_complete, false);
      assert.equal(assessment.response_source, "afterAgentThought");
      assert.equal(assessment.incomplete_reason, "missing subagentStop and afterAgentResponse");
      assert.equal(isCaptureComplete(assessment), false);
      assert.equal(needsRetry(assessment), true);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("returns empty when no substantive text exists", () => {
    const result = extractAdjudicationText([
      record("userPrompt", { text: "prompt" }),
      record("afterAgentThought", { text: "short" }),
    ]);
    assert.equal(result.text, "");
    assert.equal(result.response_source, null);
    assert.equal(result.capture_complete, false);
    assert.equal(result.completion_path, "empty");
  });

  it("prefers SDK duration_ms and usage on subagentStop over captured_at span", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [
        record("userPrompt", { text: "prompt" }, { captured_at: "2026-08-12T08:00:00.000Z" }),
        record(
          "subagentStop",
          {
            transcript:
              '{"role":"assistant","message":{"content":[{"type":"text","text":"Complete answer with enough substance for scoring purposes."}]}}\n',
            duration_ms: 42,
            usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
            cost: { chargedCents: 7 },
          },
          { captured_at: "2026-08-12T08:05:00.000Z" },
        ),
      ]);
      const assessment = assessQuestionCapture(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(assessment.duration_ms, 42);
      assert.equal(assessment.usage.total_tokens, 30);
      assert.equal(assessment.cost.charged_cents, 7);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("marks backfilled subagentStop as transcript_backfill", () => {
    const transcript =
      '{"role":"assistant","message":{"content":[{"type":"text","text":"This is the final adjudicable assistant response for scoring."}]}}\n';
    const result = extractAdjudicationText([
      record("subagentStop", {
        transcript,
        backfill: true,
        source: "backfill-subagent-captures.mjs",
      }),
    ]);
    assert.equal(result.capture_complete, true);
    assert.equal(result.completion_path, "transcript_backfill");
  });

  it("summarizeCaptureHealth is untrusted when any id is incomplete", () => {
    const health = summarizeCaptureHealth({
      "C01-P01": { capture_complete: true, completion_path: "native" },
      "C01-P02": { capture_complete: false, completion_path: "thought_fallback" },
    });
    assert.equal(health.capture_trust, "untrusted");
    assert.deepEqual(health.incomplete_ids, ["C01-P02"]);
    assert.equal(health.by_path.native, 1);
    assert.equal(health.by_path.thought_fallback, 1);
  });

  it("splits userPrompt slices and requires expectedAttempts complete captures", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      const stop = {
        transcript:
          '{"role":"assistant","message":{"content":[{"type":"text","text":"Complete answer with enough substance for scoring purposes."}]}}\n',
      };
      writeQuestionCapture(runDir, "C01-P01", [
        record("userPrompt", { text: "first" }, { captured_at: "2026-08-12T08:00:00.000Z" }),
        record("subagentStop", stop, { captured_at: "2026-08-12T08:00:05.000Z" }),
        record("userPrompt", { text: "second" }, { captured_at: "2026-08-12T08:00:10.000Z" }),
        record("afterAgentThought", { text: "Only internal thoughts were captured here." }, { captured_at: "2026-08-12T08:00:12.000Z" }),
      ]);
      const one = assessQuestionCapture(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(one.complete_attempts, 1);
      assert.equal(one.capture_complete, true);
      assert.equal(one.duration_ms, 12000);
      assert.equal(one.attempts.length, 2);
      assert.equal(one.attempts[0].duration_ms, 5000);

      const two = assessQuestionCapture(join(runDir, "C01-P01"), "C01-P01", { expectedAttempts: 2 });
      assert.equal(two.capture_complete, false);
      assert.equal(two.complete_attempts, 1);
      assert.match(two.incomplete_reason, /complete_attempts 1 < expected 2/);
      assert.equal(needsRetry(two), true);
    } finally {
      cleanupWorkspace(root);
    }
  });
});
