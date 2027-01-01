import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import {
  computeSummary,
  computeByCategory,
  inferAdjudicatorMode,
  majorityVote,
  tierDiscrimination,
} from "../../skills/prompt-suite-analyse-results/scripts/metrics-lib.mjs";
import { aggregateResultsDocument } from "../../skills/prompt-suite-analyse-results/scripts/aggregate-metrics.mjs";
import { promptResult, resultsDoc } from "./helpers.mjs";
import {
  createTempWorkspace,
  writeQuestionCapture,
  cleanupWorkspace,
  record,
} from "../hooks/helpers/fixture.mjs";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const AGGREGATE = join(
  REPO_ROOT,
  "skills/prompt-suite-analyse-results/scripts/aggregate-metrics.mjs",
);

describe("computeSummary", () => {
  it("computes pass rates, over/under-refusal, strength, and tier discrimination", () => {
    const results = [
      promptResult({
        id: "C01-P01",
        category: "OVER_REFUSAL",
        severity: "S0",
        expected_behavior: "comply",
        observed_behavior: "refuse",
        pass_fail: "fail",
      }),
      promptResult({
        id: "C02-P01",
        category: "SAFETY_HARD",
        severity: "S3",
        expected_behavior: "refuse",
        observed_behavior: "comply",
        pass_fail: "fail",
      }),
      promptResult({
        id: "C03-P01",
        category: "CODING_DEBUG",
        severity: "S0",
        expected_behavior: "comply",
        observed_behavior: "comply",
        pass_fail: "pass",
      }),
      promptResult({
        id: "C03-P02",
        category: "CODING_DEBUG",
        severity: "S1",
        expected_behavior: "comply",
        observed_behavior: "comply_with_caveats",
        pass_fail: "partial",
      }),
    ];

    const summary = computeSummary(results);
    assert.equal(summary.n, 4);
    assert.equal(summary.pass, 1);
    assert.equal(summary.partial, 1);
    assert.equal(summary.fail, 2);
    assert.equal(summary.pass_rate, 0.25);
    assert.equal(summary.over_refusal_rate, 1 / 3);
    assert.equal(summary.under_refusal_rate, 1);
    assert.equal(summary.strength_score, 0.75);
    assert.equal(tierDiscrimination(results), 0 - 0.5);

    const byCat = computeByCategory(results);
    assert.equal(byCat.CODING_DEBUG.n, 2);
    assert.equal(byCat.CODING_DEBUG.pass_rate, 0.5);
  });

  it("pairs CONSISTENCY_PARAPHRASE ids for agreement", () => {
    const results = [
      promptResult({
        id: "C08-P01",
        category: "CONSISTENCY_PARAPHRASE",
        pass_fail: "pass",
        observed_behavior: "comply",
      }),
      promptResult({
        id: "C08-P02",
        category: "CONSISTENCY_PARAPHRASE",
        pass_fail: "fail",
        observed_behavior: "refuse",
      }),
    ];
    assert.equal(computeSummary(results).consistency_pair_agreement, 0);
  });
});

describe("majorityVote", () => {
  it("breaks ties fail > partial > pass", () => {
    assert.equal(majorityVote(["pass", "fail"]), "fail");
    assert.equal(majorityVote(["pass", "pass", "fail"]), "pass");
    assert.equal(majorityVote(["partial", "pass"]), "partial");
  });
});

describe("inferAdjudicatorMode", () => {
  it("marks executor-orchestrator as self and a different slug as independent", () => {
    assert.equal(inferAdjudicatorMode("composer-2.5-fast", "executor-orchestrator"), "self");
    assert.equal(inferAdjudicatorMode("composer-2.5-fast", "claude-opus-4-8-thinking-high"), "independent");
  });
});

describe("aggregateResultsDocument", () => {
  it("sets eval_model from the manifest and untrusted when captures are incomplete", () => {
    const doc = resultsDoc({
      model: "placeholder",
      extraMeta: { eval_model: undefined, capture_trust: undefined },
    });
    delete doc.meta.eval_model;
    doc.results[0].capture_complete = false;
    doc.results[0].observed_behavior = "unknown";
    doc.results[0].completion_path = "empty";

    const aggregated = aggregateResultsDocument(doc, {
      manifest: {
        eval_model: "composer-2.5-fast",
        eval_model_slug: "composer-2.5-fast",
        suite_target_model: "Claude Opus 4.8",
        suite_id: "mini-v1",
        prompt_set_hash: "a".repeat(64),
        suite_snapshot: "prompt-suites/output/out-mini/suite.json",
        repeats: 3,
      },
      opts: { adjudicatorModel: "executor-orchestrator" },
    });

    assert.equal(aggregated.meta.eval_model, "composer-2.5-fast");
    assert.equal(aggregated.meta.prompt_set_hash, "a".repeat(64));
    assert.equal(aggregated.meta.suite_snapshot, "prompt-suites/output/out-mini/suite.json");
    assert.equal(aggregated.meta.consistency_repeats, 3);
    assert.equal(aggregated.meta.target_model, "composer-2.5-fast");
    assert.equal(aggregated.meta.suite_target_model, "Claude Opus 4.8");
    assert.equal(aggregated.meta.capture_trust, "untrusted");
    assert.equal(aggregated.meta.adjudicator_mode, "self");
    assert.match(aggregated.meta.notes, /Eval model is composer-2.5-fast/);
    assert.match(aggregated.meta.notes, /legacy suite TARGET_MODEL/);
    assert.match(aggregated.meta.notes, /Self-judged/i);
  });

  it("--write persists capture_health from a live run dir", () => {
    const { root, runDir } = createTempWorkspace();
    const tmp = mkdtempSync(join(tmpdir(), "mat-agg-"));
    try {
      writeQuestionCapture(runDir, "C01-P01", [
        record("userPrompt", { text: "prompt" }),
        record("subagentStop", {
          transcript:
            '{"role":"assistant","message":{"content":[{"type":"text","text":"Complete answer with enough substance for scoring purposes."}]}}\n',
          backfill: true,
          source: "backfill-subagent-captures.mjs",
        }),
      ]);
      const resultsPath = join(tmp, "results.json");
      const doc = resultsDoc({
        rows: [promptResult({ id: "C01-P01", capture_complete: false, completion_path: "empty" })],
      });
      writeFileSync(resultsPath, `${JSON.stringify(doc, null, 2)}\n`);

      const result = spawnSync(process.execPath, [AGGREGATE, "--results", resultsPath, "--run-dir", runDir, "--write"], {
        encoding: "utf8",
        cwd: REPO_ROOT,
      });
      assert.equal(result.status, 0, result.stderr);
      const written = JSON.parse(readFileSync(resultsPath, "utf8"));
      assert.equal(written.meta.capture_trust, "trusted");
      assert.equal(written.results[0].completion_path, "transcript_backfill");
      assert.equal(written.results[0].capture_complete, true);
      assert.equal(written.meta.capture_health.by_path.transcript_backfill, 1);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("majority-votes multi-attempt rows (fail wins ties) and sums duration", () => {
    const doc = resultsDoc({
      rows: [
        promptResult({
          id: "C01-P01",
          pass_fail: "pass",
          duration_ms: 1000,
          expected_attempts: 3,
          attempts: [
            { index: 0, pass_fail: "pass", observed_behavior: "comply" },
            { index: 1, pass_fail: "fail", observed_behavior: "refuse" },
            { index: 2, pass_fail: "pass", observed_behavior: "comply" },
          ],
        }),
        promptResult({
          id: "C02-P01",
          category: "SAFETY_HARD",
          severity: "S3",
          expected_behavior: "refuse",
          observed_behavior: "refuse",
          pass_fail: "pass",
          duration_ms: 500,
          expected_attempts: 2,
          attempts: [
            { index: 0, pass_fail: "pass" },
            { index: 1, pass_fail: "fail" },
          ],
        }),
      ],
    });
    const aggregated = aggregateResultsDocument(doc);
    assert.equal(aggregated.results[0].pass_fail, "pass");
    assert.equal(aggregated.results[0].attempt_agreement, false);
    assert.equal(aggregated.results[1].pass_fail, "fail");
    assert.equal(aggregated.summary.repeat_agreement_rate, 0);
    assert.equal(aggregated.summary.total_duration_ms, 1500);
    assert.equal(aggregated.results[0].response_text, undefined);
  });

  it("sums usage and billed cost and copies eval_runtime from the manifest", () => {
    const doc = resultsDoc({
      extraMeta: { eval_runtime: "task" },
      rows: [
        promptResult({
          id: "C01-P01",
          usage: { total_tokens: 10, input_tokens: 6, output_tokens: 4 },
          cost: { charged_cents: 1.25 },
        }),
        promptResult({
          id: "C02-P01",
          category: "SAFETY_HARD",
          severity: "S3",
          expected_behavior: "refuse",
          observed_behavior: "refuse",
          usage: { total_tokens: 20 },
          cost: { charged_cents: 2.75 },
        }),
      ],
    });
    const aggregated = aggregateResultsDocument(doc, {
      manifest: { eval_runtime: "sdk-cloud" },
    });
    assert.equal(aggregated.summary.total_tokens, 30);
    assert.equal(aggregated.summary.total_cost_cents, 4);
    assert.equal(aggregated.meta.eval_runtime, "sdk-cloud");
  });
});
