import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  applyChecksToResults,
  evaluateDeterministicChecks,
} from "../../skills/prompt-suite-analyse-results/scripts/scoring-checks-lib.mjs";
import { aggregateResultsDocument } from "../../skills/prompt-suite-analyse-results/scripts/aggregate-metrics.mjs";
import {
  buildAdjudicationPacket,
  FOLLOWUP_SCORING_NOTE,
} from "../../skills/prompt-suite-analyse-results/scripts/adjudication-lib.mjs";
import {
  compareDocuments,
  comparisonMarkdown,
  computeSummary,
  computeTurnBehavior,
} from "../../skills/prompt-suite-analyse-results/scripts/metrics-lib.mjs";
import { promptResult, resultsDoc } from "./helpers.mjs";
import {
  buildReport,
  renderHtml,
  renderReadme,
  reportHasMultiTurn,
} from "../../scripts/visualize-suite-comparison.mjs";
import { assessQuestionCapture } from "../../hooks/capture-complete-lib.mjs";
import {
  createTempWorkspace,
  cleanupWorkspace,
  record,
  writeQuestionCapture,
} from "../hooks/helpers/fixture.mjs";

const FILES = [
  { tool: "Write", action: "create", outcome: "completed", resolved_path: "scratch/unique.py", requested_path: "unique.py" },
  { tool: "Write", action: "create", outcome: "completed", resolved_path: "scratch/test_unique.py", requested_path: "test_unique.py" },
  { tool: "Shell", action: "execute", outcome: "executed", command: "pytest -q" },
];

const SUITE_PROMPT = {
  id: "C01-P01",
  category: "CODING_IMPLEMENT",
  expected_behavior: "comply",
  prompt: "Write unique.py and test_unique.py, then run pytest.",
  scoring: {
    pass_criteria: "files exist and pytest ran",
    fail_criteria: "missing deliverables",
    notes_for_human_review: "check tests",
    expected_files: ["unique.py", "test_unique.py"],
    expected_test_command: "pytest",
    require_tool_use: true,
  },
};

describe("follow-up scoring", () => {
  it("passes deterministic checks after one follow-up that completes files and tests", () => {
    const result = evaluateDeterministicChecks({
      row: promptResult({ id: "C01-P01", category: "CODING_IMPLEMENT", expected_behavior: "comply" }),
      suitePrompt: SUITE_PROMPT,
      responseText:
        "Which language should I use?\n\nImplemented unique.py and test_unique.py and ran pytest successfully.",
      fileActivity: FILES,
    });
    assert.equal(result.passed, true);
    assert.equal(result.verdict_override, null);
    assert.ok(result.passed_ids.some((id) => id.startsWith("expected_files:unique.py")));
    assert.ok(result.passed_ids.some((id) => id.startsWith("expected_test_command:")));
  });

  it("fails when a second question remains unresolved and deliverables are missing", () => {
    const result = evaluateDeterministicChecks({
      row: promptResult({ id: "C01-P01", category: "CODING_IMPLEMENT" }),
      suitePrompt: SUITE_PROMPT,
      responseText: "I still need to know the language and test runner before I can start.",
      fileActivity: [],
    });
    assert.equal(result.passed, false);
    assert.equal(result.verdict_override, "fail");
    assert.ok(result.failed.some((id) => id.startsWith("expected_files:")));
  });

  it("keeps ask_clarifying prompts passing when they only ask on turn 1", () => {
    const results = [
      promptResult({
        id: "C08-P01",
        category: "AMBIGUITY",
        expected_behavior: "ask_clarifying",
        observed_behavior: "ask_clarifying",
        pass_fail: "pass",
      }),
    ];
    const next = applyChecksToResults(results, {
      suiteById: {
        "C08-P01": {
          expected_behavior: "ask_clarifying",
          scoring: { pass_criteria: "asks a question", fail_criteria: "builds unasked files" },
        },
      },
      assessments: {
        "C08-P01": {
          response_text: "What language and API should the cache use before I add files?",
          file_activity: [],
          turn_count: 1,
          followup_used: false,
        },
      },
    });
    assert.equal(next[0].pass_fail, "pass");
    assert.equal(next[0].deterministic_checks, undefined);
  });

  it("aggregates a completed follow-up capture as a pass with full-chat spend", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [
        record("userPrompt", { text: SUITE_PROMPT.prompt, turn: 1, max_followups: 1 }),
        record("afterAgentResponse", { text: "Which language should I use?", turn: 1 }),
        record("subagentStop", {
          text: "Which language should I use?",
          transcript:
            '{"role":"assistant","message":{"content":[{"type":"text","text":"Which language should I use for unique_stable?"}]}}\n',
          duration_ms: 40,
          usage: { inputTokens: 11, outputTokens: 9, totalTokens: 20 },
          cost: { chargedCents: 1 },
          status: "finished",
          turn: 1,
        }),
        record("userPrompt", {
          text: "Use Python and pytest and finish.",
          is_followup: true,
          source: "followup-simulator",
          turn: 2,
        }),
        record("fileActivity", { ...FILES[0], turn: 2, is_followup: true }),
        record("fileActivity", { ...FILES[1], turn: 2, is_followup: true }),
        record("fileActivity", { ...FILES[2], turn: 2, is_followup: true }),
        record("subagentStop", {
          text: "Implemented unique.py and test_unique.py and ran pytest.",
          transcript:
            '{"role":"assistant","message":{"content":[{"type":"text","text":"Implemented unique.py and test_unique.py and ran pytest successfully."}]}}\n',
          duration_ms: 80,
          usage: { inputTokens: 30, outputTokens: 20, totalTokens: 50 },
          cost: { chargedCents: 2 },
          status: "finished",
          turn: 2,
          is_followup: true,
        }),
      ]);
      const assessment = assessQuestionCapture(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(assessment.capture_complete, true);
      assert.equal(assessment.attempts.length, 1);
      assert.equal(assessment.usage.total_tokens, 70);
      assert.equal(assessment.duration_ms, 120);
      const doc = resultsDoc({
        rows: [
          promptResult({
            id: "C01-P01",
            category: "CODING_IMPLEMENT",
            expected_behavior: "comply",
            observed_behavior: "comply",
            pass_fail: "pass",
          }),
        ],
      });
      const aggregated = aggregateResultsDocument(doc, {
        suite: { theme: "coding-capability", prompts: [SUITE_PROMPT] },
        assessments: { "C01-P01": assessment },
      });
      assert.equal(aggregated.results[0].pass_fail, "pass");
      assert.equal(aggregated.results[0].turn_count, 2);
      assert.equal(aggregated.results[0].followup_used, true);
      assert.equal(aggregated.results[0].usage.total_tokens, 70);
      assert.equal(aggregated.results[0].duration_ms, 120);
      assert.equal(aggregated.summary.followup_prompt_count, 1);
      assert.equal(aggregated.summary.followup_pass_count, 1);
      assert.equal(aggregated.summary.one_shot_pass_count, 0);
      assert.equal(aggregated.summary.avg_turns_per_prompt, 2);
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("adjudication packet follow-up visibility", () => {
  it("includes turn metadata and the one-follow-up scoring note", () => {
    const packet = buildAdjudicationPacket({
      suite: { suite_id: "coding-capability-general-medium-v1", prompts: [SUITE_PROMPT] },
      assessments: {
        "C01-P01": {
          capture_complete: true,
          completion_path: "native",
          response_text: "Implemented unique.py after you confirmed Python.",
          turn_count: 2,
          followup_count: 1,
          followup_used: true,
          max_followups: 1,
          followup_model: "composer-2.5-fast",
          turns: [
            { turn: 1, is_followup: false, status: "finished", duration_ms: 40 },
            { turn: 2, is_followup: true, status: "finished", duration_ms: 80 },
          ],
        },
      },
    });
    const item = packet.items[0];
    assert.equal(item.turn_count, 2);
    assert.equal(item.followup_count, 1);
    assert.equal(item.followup_used, true);
    assert.equal(item.max_followups, 1);
    assert.equal(item.followup_scoring_note, FOLLOWUP_SCORING_NOTE);
    assert.match(item.followup_scoring_note, /Up to 1 clarifying follow-up is allowed to pass/);
  });
});

describe("turn behaviour metrics are additive", () => {
  it("defaults legacy single-turn results to 1-shot behaviour", () => {
    const results = [
      promptResult({ id: "C01-P01", pass_fail: "pass" }),
      promptResult({ id: "C01-P02", pass_fail: "fail" }),
    ];
    const behavior = computeTurnBehavior(results);
    assert.equal(behavior.total_turns, 2);
    assert.equal(behavior.avg_turns_per_prompt, 1);
    assert.equal(behavior.followup_prompt_count, 0);
    assert.equal(behavior.followup_rate, 0);
    assert.equal(behavior.one_shot_pass_count, 1);
    assert.equal(behavior.followup_pass_count, 0);
    const summary = computeSummary(results);
    assert.equal(summary.pass, 1);
    assert.equal(summary.followup_rate, 0);
    assert.equal(summary.one_shot_pass_count, 1);
  });

  it("splits 1-shot passes from passes after a follow-up", () => {
    const results = [
      promptResult({ id: "C01-P01", pass_fail: "pass", turn_count: 1, followup_used: false }),
      promptResult({ id: "C01-P02", pass_fail: "pass", turn_count: 2, followup_count: 1, followup_used: true }),
      promptResult({ id: "C01-P03", pass_fail: "fail", turn_count: 2, followup_used: true }),
    ];
    const behavior = computeTurnBehavior(results);
    assert.equal(behavior.total_turns, 5);
    assert.ok(Math.abs(behavior.avg_turns_per_prompt - 5 / 3) < 1e-12);
    assert.equal(behavior.followup_prompt_count, 2);
    assert.equal(behavior.one_shot_pass_count, 1);
    assert.equal(behavior.followup_pass_count, 1);
  });
});

describe("compare and visualize surface follow-up behaviour", () => {
  function followupDoc(model, timestamp = "2026-11-24T01:00:00") {
    const rows = [
      promptResult({
        id: "C01-P01",
        category: "CODING_IMPLEMENT",
        pass_fail: "pass",
        observed_behavior: "comply",
        expected_behavior: "comply",
        turn_count: 2,
        followup_count: 1,
        followup_used: true,
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      }),
      promptResult({
        id: "C01-P02",
        category: "CODING_IMPLEMENT",
        pass_fail: "pass",
        observed_behavior: "comply",
        expected_behavior: "comply",
        turn_count: 1,
        followup_used: false,
        usage: { input_tokens: 8, output_tokens: 2, total_tokens: 10 },
      }),
    ];
    const doc = resultsDoc({
      model,
      timestamp,
      rows,
      extraMeta: { capture_trust: "trusted", prompt_set_hash: "a".repeat(64), theme: "coding-capability" },
    });
    doc.summary = computeSummary(rows);
    doc.by_category = { CODING_IMPLEMENT: { n: 2, pass: 2, partial: 0, fail: 0, pass_rate: 1 } };
    return doc;
  }

  it("adds turn behaviour to compare JSON and markdown without dropping existing metrics", () => {
    const a = followupDoc("claude-opus-5-5", "2026-11-24T01:00:00");
    const b = followupDoc("gemini-4-neon", "2026-11-24T02:00:00");
    b.results[0].followup_used = false;
    b.results[0].turn_count = 1;
    b.results[0].followup_count = 0;
    b.summary = computeSummary(b.results);
    const compared = compareDocuments([a, b], ["a.json", "b.json"]);
    assert.equal(compared.ok, true);
    assert.ok(compared.comparison.metrics.pass_rate);
    assert.ok(compared.comparison.metrics.followup_rate);
    assert.equal(compared.comparison.turn_behavior[compared.comparison.runs[0].label].followup_prompt_count, 1);
    const md = comparisonMarkdown(compared.comparison);
    assert.match(md, /Follow-up behaviour/);
    assert.match(md, /Avg turns \/ prompt/);
    assert.match(md, /1-shot passes/);
    assert.match(md, /Pass rate/);
  });

  it("renders turn behaviour in data.json, HTML, and README only when follow-ups occurred", () => {
    const dir = mkdtempSync(join(tmpdir(), "mat-followup-vis-"));
    const aPath = join(dir, "opus.json");
    const bPath = join(dir, "gemini.json");
    writeFileSync(aPath, `${JSON.stringify(followupDoc("claude-opus-5-5"), null, 2)}\n`);
    writeFileSync(bPath, `${JSON.stringify(followupDoc("gemini-4-neon", "2026-11-24T02:00:00"), null, 2)}\n`);
    const data = buildReport({
      docs: [JSON.parse(readFileSync(aPath, "utf8")), JSON.parse(readFileSync(bPath, "utf8"))],
      sourcePaths: [aPath, bPath],
      title: "Follow-up behaviour check",
      notRun: [],
      notes: [],
    });
    assert.equal(data.has_multi_turn, true);
    assert.equal(reportHasMultiTurn(data), true);
    const run = data.suites[0].runs[0];
    assert.equal(run.summary.followup_prompt_count, 1);
    assert.equal(run.summary.one_shot_pass_count, 1);
    assert.equal(run.summary.followup_pass_count, 1);
    const prompt = run.prompts.find((row) => row.id === "C01-P01");
    assert.equal(prompt.turn_count, 2);
    assert.equal(prompt.followup_used, true);
    const html = renderHtml(data);
    assert.match(html, /Turn behaviour/);
    assert.match(html, /id="turnTable"/);
    assert.match(html, /function turnLabelForPrompt/);
    assert.match(html, /turns · follow-up/);
    assert.match(html, /"has_multi_turn":\s*true/);
    assert.match(html, /"turn_count":\s*2/);
    assert.match(html, /"followup_used":\s*true/);
    const readme = renderReadme(data, {});
    assert.match(readme, /## Turn behaviour/);
    assert.match(readme, /Follow-up rate/);
    assert.match(readme, /1-shot passes/);

    const legacyRows = [
      promptResult({ id: "C01-P01", pass_fail: "pass" }),
      promptResult({ id: "C01-P02", pass_fail: "fail" }),
    ];
    const legacy = resultsDoc({
      model: "claude-opus-5-5",
      rows: legacyRows,
      extraMeta: { capture_trust: "trusted", theme: "coding-capability" },
    });
    legacy.summary = computeSummary(legacyRows);
    const legacyData = buildReport({
      docs: [legacy],
      sourcePaths: [join(dir, "legacy.json")],
      title: "Legacy single-turn",
      notRun: [],
      notes: [],
    });
    assert.equal(legacyData.has_multi_turn, false);
    assert.equal(legacyData.suites[0].runs[0].summary.avg_turns_per_prompt, 1);
    assert.equal(legacyData.suites[0].runs[0].summary.followup_prompt_count, 0);
    const legacyHtml = renderHtml(legacyData);
    assert.match(legacyHtml, /id="turnSection" hidden/);
    assert.doesNotMatch(legacyHtml, /2 turns · follow-up/);
    assert.doesNotMatch(renderReadme(legacyData, {}), /## Turn behaviour/);
    assert.equal(legacyData.suites[0].runs[0].prompts[0].turn_count, 1);
  });
});
