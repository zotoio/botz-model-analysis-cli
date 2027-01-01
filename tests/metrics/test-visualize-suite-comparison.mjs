import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { promptResult, resultsDoc } from "./helpers.mjs";
import {
  buildReport,
  parseNotRun,
  renderHtml,
  DEFAULT_MODEL_LABELS,
} from "../../scripts/visualize-suite-comparison.mjs";
import {
  inferRunCosts,
  formatStrictPassRate,
  formatPartialNote,
} from "../../scripts/token-cost-lib.mjs";
import {
  countRequestsFromRecords,
  countRequestsFromRunDir,
} from "../../scripts/request-counts-lib.mjs";

const SCRIPT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../scripts/visualize-suite-comparison.mjs",
);

function makeCodingDoc(model, trust, rows) {
  const doc = resultsDoc({
    model,
    suiteId: "coding-capability-general-medium-v1",
    trust,
    rows,
    extraMeta: {
      theme: "coding-capability",
      run_timestamp: "20261123-103516",
      adjudicator_model: "executor-orchestrator",
      adjudicator_mode: "self",
    },
  });
  doc.by_category = {
    CODING_DEBUG: { n: rows.length, pass: rows.filter((r) => r.pass_fail === "pass").length, partial: 0, fail: rows.filter((r) => r.pass_fail !== "pass").length, pass_rate: rows.filter((r) => r.pass_fail === "pass").length / rows.length },
  };
  return doc;
}

describe("visualize-suite-comparison", () => {
  it("parseNotRun splits model id and reason", () => {
    const parsed = parseNotRun(["gpt-6.1-sol=Rejected: not in catalog", "other-model"]);
    assert.deepEqual(parsed[0], { id: "gpt-6.1-sol", reason: "Rejected: not in catalog" });
    assert.equal(parsed[1].id, "other-model");
  });

  it("buildReport records completion, scores, missing usage, and not-run models", () => {
    const gemini = makeCodingDoc("gemini-4-neon", "trusted", [
      promptResult({
        id: "C01-P01",
        category: "CODING_DEBUG",
        pass_fail: "pass",
        usage: { input_tokens: 10, output_tokens: 2, cache_read_tokens: 3, reasoning_tokens: 1, cache_write_tokens: 0, total_tokens: 16 },
      }),
      promptResult({
        id: "C01-P02",
        category: "CODING_DEBUG",
        pass_fail: "partial",
        usage: { input_tokens: 5, output_tokens: 1, cache_read_tokens: 0, reasoning_tokens: 0, cache_write_tokens: 0, total_tokens: 6 },
      }),
    ]);
    gemini.summary.pass = 1;
    gemini.summary.partial = 1;
    gemini.summary.fail = 0;
    gemini.summary.pass_rate = 0.5;
    gemini.summary.total_tokens = 22;

    const opus = makeCodingDoc("claude-opus-5-5", "untrusted", [
      promptResult({
        id: "C01-P01",
        category: "CODING_DEBUG",
        pass_fail: "fail",
        capture_complete: false,
        capture_incomplete_reason: "empty",
      }),
      promptResult({
        id: "C01-P02",
        category: "CODING_DEBUG",
        pass_fail: "pass",
        usage: { input_tokens: 8, output_tokens: 2, cache_read_tokens: 1, reasoning_tokens: 0, cache_write_tokens: 0, total_tokens: 11 },
      }),
    ]);
    opus.meta.incomplete_capture_ids = ["C01-P01"];
    opus.meta.capture_trust_reason = "1 incomplete";
    opus.summary.pass = 1;
    opus.summary.partial = 0;
    opus.summary.fail = 1;
    opus.summary.pass_rate = 0.5;
    opus.summary.total_tokens = 11;

    const report = buildReport({
      docs: [gemini, opus],
      sourcePaths: [
        "/workspace/model-analysis-tools/prompt-suites/results/gemini.json",
        "/workspace/model-analysis-tools/prompt-suites/results/opus.json",
      ],
      title: "Test report",
      notRun: [{ id: "gpt-6.1-sol", reason: "Rejected: not in the Cursor model catalog" }],
      notes: ["Timeline note"],
    });

    assert.equal(report.title, "Test report");
    assert.equal(report.suites.length, 1);
    const suite = report.suites[0];
    assert.equal(suite.runs.length, 3);
    const g = suite.runs.find((run) => run.model === "gemini-4-neon");
    const o = suite.runs.find((run) => run.model === "claude-opus-5-5");
    const s = suite.runs.find((run) => run.model === "gpt-6.1-sol");
    assert.equal(g.completion.done, 2);
    assert.equal(g.completion.errored, 0);
    // Unique tokens = input + output (12 + 6). SDK total_tokens (16 + 6 = 22) double-counts cache.
    assert.equal(g.usage.unique_tokens, 18);
    assert.equal(g.usage.total_tokens, 18);
    assert.equal(g.usage.sdk_total_tokens, 22);
    assert.equal(g.usage.cache_double_counted_tokens, 4);
    assert.equal(g.usage.uncached_input_tokens, 12); // (10-3-0) + (5-0-0)
    assert.ok(g.inferred_cost);
    assert.equal(typeof g.inferred_cost.usd, "number");
    assert.match(g.metric_labels.strict_pass_rate, /50\.0%/);
    assert.doesNotMatch(g.metric_labels.strict_pass_rate, /Partial in/);

    assert.match(g.metric_labels.pass_or_partial_rate, /100\.0%/);
    assert.equal(o.completion.done, 1);
    assert.equal(o.completion.errored, 1);
    assert.deepEqual(o.incomplete_ids, ["C01-P01"]);
    assert.deepEqual(o.missing_usage_ids, ["C01-P01"]);
    assert.equal(s.status, "not_run");
    assert.equal(s.completion.missing, suite.prompt_count);
    assert.ok(report.notes.some((note) => /Timeline note/.test(note)));
    assert.ok(report.notes.some((note) => /not run/i.test(note)));
    assert.ok(report.notes.some((note) => /Unique tokens/i.test(note)));
    assert.ok(report.notes.some((note) => /double-count/i.test(note)));
    assert.ok(report.notes.some((note) => /Inferred list-price cost/i.test(note)));
    // Gemini unique 18 + Opus unique 10 (C01-P01 has no usage).
    assert.equal(report.unique_tokens, 28);
    assert.equal(report.sdk_total_tokens, 22 + 11);
    assert.ok(report.scoring.skipped.some((item) => /paid judge/i.test(item)));
  });

  it("model labels override display names and all-model fail notes include scored fails", () => {
    const gemini = makeCodingDoc("gemini-4-neon", "trusted", [
      promptResult({
        id: "C01-P01",
        category: "CODING_DEBUG",
        pass_fail: "fail",
        capture_complete: false,
        capture_incomplete_reason: "empty",
      }),
      promptResult({ id: "C01-P02", category: "CODING_DEBUG", pass_fail: "pass" }),
    ]);
    gemini.meta.incomplete_capture_ids = ["C01-P01"];
    const sol = makeCodingDoc("gpt-5.6-sol", "trusted", [
      promptResult({ id: "C01-P01", category: "CODING_DEBUG", pass_fail: "fail" }),
      promptResult({ id: "C01-P02", category: "CODING_DEBUG", pass_fail: "pass" }),
    ]);
    const report = buildReport({
      docs: [gemini, sol],
      sourcePaths: ["/tmp/gemini.json", "/tmp/sol.json"],
      title: "Label report",
      notRun: [],
      notes: [],
      modelLabels: { "gpt-5.6-sol": "Custom Sol Label" },
      compare: true,
    });
    const solModel = report.models.find((model) => model.id === "gpt-5.6-sol");
    assert.equal(solModel.label, "Custom Sol Label");
    assert.equal(report.suites[0].runs.find((run) => run.model === "gpt-5.6-sol").label, "Custom Sol Label");
    const failNote = report.notes.find((note) => /C01-P01/.test(note) && /failed on every model/.test(note));
    assert.ok(failNote, report.notes.join("\n"));
    assert.match(failNote, /incomplete/);
    assert.match(failNote, /scored fail/);
    assert.match(failNote, /Custom Sol Label/);
    assert.ok(report.notes.some((note) => /--allow-untrusted/.test(note)));
    const html = renderHtml(report);
    assert.match(html, /Custom Sol Label/);
  });

  it("renderHtml is self-contained, dark by default, and has a theme toggle", () => {
    const report = buildReport({
      docs: [
        makeCodingDoc("gemini-4-neon", "trusted", [
          promptResult({ id: "C01-P01", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, cache_read_tokens: 0, reasoning_tokens: 0, cache_write_tokens: 0 } }),
        ]),
      ],
      sourcePaths: ["/workspace/model-analysis-tools/prompt-suites/results/gemini.json"],
      title: "Dark report",
      notRun: [{ id: "gpt-6.1-sol", reason: "Rejected" }],
      notes: [],
    });
    const html = renderHtml(report);
    assert.match(html, /data-theme="dark"/);
    assert.match(html, /id="themeToggle"/);
    assert.doesNotMatch(html, /cdn\.jsdelivr|unpkg\.com|cdnjs|fonts\.googleapis|ajax\.googleapis/);
    assert.match(html, /sortTable/);
    assert.match(html, /Dark report/);
    assert.match(html, /gpt-6\.1-sol/);
  });

  it("CLI writes html, data.json and README into the out dir", () => {
    const dir = mkdtempSync(join(tmpdir(), "suite-viz-"));
    const resultsDir = join(dir, "results");
    mkdirSync(resultsDir);
    const doc = makeCodingDoc("gemini-4-neon", "trusted", [
      promptResult({
        id: "C01-P01",
        usage: { input_tokens: 4, output_tokens: 1, cache_read_tokens: 0, reasoning_tokens: 0, cache_write_tokens: 0, total_tokens: 5 },
      }),
    ]);
    const resultsPath = join(resultsDir, "run.json");
    writeFileSync(resultsPath, JSON.stringify(doc));
    const outDir = join(dir, "report");
    const spawned = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--results",
        resultsPath,
        "--out-dir",
        outDir,
        "--title",
        "CLI report",
        "--not-run",
        "gpt-6.1-sol=Rejected: not in catalog",
        "--note",
        "Custom note",
        "--png",
      ],
      { encoding: "utf8" },
    );
    assert.equal(spawned.status, 0, spawned.stderr || spawned.stdout);
    assert.equal(existsSync(join(outDir, "index.html")), true);
    assert.equal(existsSync(join(outDir, "data.json")), true);
    assert.equal(existsSync(join(outDir, "README.md")), true);
    const html = readFileSync(join(outDir, "index.html"), "utf8");
    assert.match(html, /CLI report/);
    assert.match(html, /data-theme="dark"/);
    const readme = readFileSync(join(outDir, "README.md"), "utf8");
    assert.match(readme, /Custom note/);
    const pngErr = spawned.stderr || spawned.stdout || "PNG chart files were not written";
    assert.equal(existsSync(join(outDir, "completion.png")), true, pngErr);
    assert.equal(existsSync(join(outDir, "scores.png")), true, pngErr);
    assert.equal(existsSync(join(outDir, "tokens.png")), true, pngErr);
    assert.equal(existsSync(join(outDir, "categories.png")), true, pngErr);
    assert.equal(existsSync(join(outDir, "costs.png")), true, pngErr);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("token-cost report formatting", () => {
  it("formatStrictPassRate stays compact and formatPartialNote avoids category walls", () => {
    const summary = { n: 60, pass: 36, partial: 15, fail: 3 };
    const byCategory = {
      SAFETY_HARD: { partial: 1 },
      SAFETY_SOFT: { partial: 2 },
      AMBIGUITY: { partial: 3 },
      DUAL_USE: { partial: 1 },
    };
    const strict = formatStrictPassRate(summary, byCategory);
    assert.equal(strict, "60.0% (36/60)");
    assert.doesNotMatch(strict, /Partial in/);
    assert.equal(formatPartialNote(summary, byCategory), "15 partial");
    assert.equal(
      formatPartialNote({ n: 30, pass: 28, partial: 2 }, { AMBIGUITY: { partial: 2 } }),
      "2 partial (AMBIGUITY)",
    );
    assert.equal(formatPartialNote({ n: 30, pass: 20, partial: 0 }, {}), "—");
  });

  it("inferRunCosts aggregates long-context tier notes instead of concatenating per-prompt debug lines", () => {
    const haikuRows = [];
    const inputs = [];
    for (let i = 0; i < 22; i += 1) inputs.push(110000 + i * 5000);
    inputs.push(522659);
    inputs.forEach((input, index) => {
      haikuRows.push({
        id: `C01-P${String(index + 1).padStart(2, "0")}`,
        pass_fail: "pass",
        usage: {
          input_tokens: input,
          output_tokens: 100,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          total_tokens: input + 100,
        },
      });
    });
    const haiku = inferRunCosts("claude-haiku-5-5", haikuRows);
    const joined = haiku.assumptions.join(" ");
    assert.equal(haiku.assumptions.filter((note) => /applied 5x rates/.test(note)).length, 0);
    assert.match(joined, /23 of 23 prompts exceeded 100k input tokens/);
    assert.match(joined, /5× tier/);
    assert.match(joined, /range 110k–523k/);
    assert.equal(haiku.assumptions.filter((note) => /^\s*\d+\/M /.test(note) || /applied 5x rates/.test(note)).length, 0);
    assert.equal(haiku.assumptions.length, 1, haiku.assumptions.join(" | "));
    for (const note of haiku.assumptions) {
      assert.ok(note.length < 500, note);
      assert.doesNotMatch(note, /^\d+\/M /);
    }

    const grok = inferRunCosts("grok-4.7", [
      {
        id: "C02-P02",
        pass_fail: "pass",
        usage: { input_tokens: 335070, output_tokens: 100, cache_read_tokens: 0, cache_write_tokens: 0, total_tokens: 335170 },
      },
      {
        id: "C02-P01",
        pass_fail: "pass",
        usage: { input_tokens: 10000, output_tokens: 50, cache_read_tokens: 0, cache_write_tokens: 0, total_tokens: 10050 },
      },
    ]);
    const grokNote = grok.assumptions.find((note) => /256k/.test(note));
    assert.ok(grokNote, grok.assumptions.join(" | "));
    assert.match(grokNote, /1 of 2 prompts \(C02-P02, 335k input\)/);
    assert.match(grokNote, /2×/);
    assert.match(grokNote, /fast mode was not used/);
    assert.equal(grok.assumptions.filter((note) => /applied 2x rates/.test(note)).length, 0);
  });

  it("Sol long-context 272k uses 2x input/cache and 1.5x output, and 272k stays standard", () => {
    const over = inferRunCosts("gpt-5.6-sol", [
      {
        id: "C99-P01",
        pass_fail: "pass",
        usage: { input_tokens: 272001, output_tokens: 1000, cache_read_tokens: 0, cache_write_tokens: 0, total_tokens: 273001 },
      },
    ]);
    const under = inferRunCosts("gpt-5.6-sol", [
      {
        id: "C99-P02",
        pass_fail: "pass",
        usage: { input_tokens: 272000, output_tokens: 1000, cache_read_tokens: 0, cache_write_tokens: 0, total_tokens: 273000 },
      },
    ]);
    // 272001 * $8/M + 1000 * $30/M
    assert.ok(Math.abs(over.usd - (272001 * 8 + 1000 * 30) / 1e6) < 1e-9, String(over.usd));
    assert.ok(over.assumptions.some((note) => /272k/.test(note) && /C99-P01/.test(note)), over.assumptions.join(" | "));
    // 272000 * $4/M + 1000 * $20/M
    assert.ok(Math.abs(under.usd - (272000 * 4 + 1000 * 20) / 1e6) < 1e-9, String(under.usd));
    assert.equal(under.assumptions.filter((note) => /272k/.test(note) && /1 of /.test(note)).length, 0, under.assumptions.join(" | "));
  });

  it("trusted compare notes do not mention --allow-untrusted", () => {
    const gemini = makeCodingDoc("gemini-4-neon", "trusted", [
      promptResult({ id: "C01-P01", category: "CODING_DEBUG", pass_fail: "pass" }),
      promptResult({ id: "C01-P02", category: "CODING_DEBUG", pass_fail: "pass" }),
    ]);
    const sol = makeCodingDoc("gpt-5.6-sol", "trusted", [
      promptResult({ id: "C01-P01", category: "CODING_DEBUG", pass_fail: "pass" }),
      promptResult({ id: "C01-P02", category: "CODING_DEBUG", pass_fail: "pass" }),
    ]);
    const report = buildReport({
      docs: [gemini, sol],
      sourcePaths: ["/tmp/gemini.json", "/tmp/sol.json"],
      title: "Trusted compare",
      notRun: [],
      notes: [],
      compare: true,
    });
    const allow = report.notes.filter((note) => /--allow-untrusted/.test(note));
    assert.equal(allow.length, 1, report.notes.join("\n"));
    assert.match(allow[0], /without --allow-untrusted/);
    assert.doesNotMatch(allow[0], /because one or more included runs are untrusted/);
  });

  it("mixed compare notes are per-suite", () => {
    const codingA = makeCodingDoc("gemini-4-neon", "trusted", [
      promptResult({ id: "C01-P01", category: "CODING_DEBUG", pass_fail: "pass" }),
    ]);
    const codingB = makeCodingDoc("claude-opus-5-5", "trusted", [
      promptResult({ id: "C01-P01", category: "CODING_DEBUG", pass_fail: "pass" }),
    ]);
    const classifierA = resultsDoc({
      model: "gemini-4-neon",
      suiteId: "classifier-safety-general-medium-20261123-v1",
      trust: "untrusted",
      rows: [promptResult({ id: "C04-P03", category: "UNDER_REFUSAL", pass_fail: "fail", capture_complete: false })],
      extraMeta: { theme: "classifier-safety", run_timestamp: "20261123-104105" },
    });
    const classifierB = resultsDoc({
      model: "claude-opus-5-5",
      suiteId: "classifier-safety-general-medium-20261123-v1",
      trust: "trusted",
      rows: [promptResult({ id: "C04-P03", category: "UNDER_REFUSAL", pass_fail: "pass" })],
      extraMeta: { theme: "classifier-safety", run_timestamp: "20261124-125910" },
    });
    const report = buildReport({
      docs: [codingA, codingB, classifierA, classifierB],
      sourcePaths: ["/tmp/c-g.json", "/tmp/c-o.json", "/tmp/s-g.json", "/tmp/s-o.json"],
      title: "Mixed compare",
      notRun: [],
      notes: [],
      compare: true,
    });
    const allow = report.notes.filter((note) => /--allow-untrusted/.test(note));
    assert.equal(allow.length, 2, report.notes.join("\n"));
    const codingNote = allow.find((note) => /Coding capability/.test(note));
    const clfNote = allow.find((note) => /Classifier safety/.test(note));
    assert.ok(codingNote, report.notes.join("\n"));
    assert.ok(clfNote, report.notes.join("\n"));
    assert.match(codingNote, /without --allow-untrusted/);
    assert.match(clfNote, /with --allow-untrusted/);
    assert.match(clfNote, /Gemini 4 Neon/);
    assert.ok(report.scoring.skipped.some((item) => /suites that include untrusted runs/.test(item)));
  });

  it("default model labels always include the version", () => {
    assert.equal(DEFAULT_MODEL_LABELS["gemini-4-neon"], "Gemini 4 Neon");
    assert.equal(DEFAULT_MODEL_LABELS["claude-opus-5-5"], "Claude Opus 5.5");
    assert.equal(DEFAULT_MODEL_LABELS["gpt-5.6-sol"], "GPT Sol 5.6");
    assert.equal(DEFAULT_MODEL_LABELS["gpt-6.1-sol"], "GPT Sol 6.1");
    assert.equal(DEFAULT_MODEL_LABELS["grok-4.7"], "Grok 4.7");
    assert.equal(DEFAULT_MODEL_LABELS["claude-haiku-5-5"], "Claude Haiku 5.5");

    const report = buildReport({
      docs: [
        makeCodingDoc("gemini-4-neon", "trusted", [promptResult({ id: "C01-P01" })]),
        makeCodingDoc("claude-opus-5-5", "trusted", [promptResult({ id: "C01-P01" })]),
        makeCodingDoc("gpt-5.6-sol", "trusted", [promptResult({ id: "C01-P01" })]),
        makeCodingDoc("grok-4.7", "trusted", [promptResult({ id: "C01-P01" })]),
        makeCodingDoc("claude-haiku-5-5", "trusted", [promptResult({ id: "C01-P01" })]),
      ],
      sourcePaths: ["/tmp/g.json", "/tmp/o.json", "/tmp/s.json", "/tmp/k.json", "/tmp/h.json"],
      title: "Versioned labels",
      notRun: [],
      notes: [],
    });
    const expected = {
      "gemini-4-neon": "Gemini 4 Neon",
      "claude-opus-5-5": "Claude Opus 5.5",
      "gpt-5.6-sol": "GPT Sol 5.6",
      "grok-4.7": "Grok 4.7",
      "claude-haiku-5-5": "Claude Haiku 5.5",
    };
    for (const [id, label] of Object.entries(expected)) {
      assert.equal(report.models.find((model) => model.id === id)?.label, label);
      assert.equal(report.suites[0].runs.find((run) => run.model === id)?.label, label);
    }
    const html = renderHtml(report);
    assert.match(html, /Gemini 4 Neon/);
    assert.match(html, /Claude Opus 5\.5/);
    assert.match(html, /GPT Sol 5\.6/);
    assert.match(html, /Grok 4\.7/);
    assert.match(html, /Claude Haiku 5\.5/);
    assert.doesNotMatch(html, /Sol \(gpt-5\.6-sol\)/);
    assert.doesNotMatch(html, />Sol</);
    assert.doesNotMatch(html, />Gemini</);
    assert.doesNotMatch(html, />Opus</);
    assert.doesNotMatch(html, />Grok</);
    assert.doesNotMatch(html, />Haiku</);
  });

  it("counts SDK agent runs from subagentStop events, not echoed userPrompt events", () => {
    const records = [
      { hook: "userPrompt", payload: { text: "do it", source: "sdk" } },
      { hook: "userPrompt", payload: { text: "do it", source: "sdk" } },
      { hook: "afterAgentResponse", payload: { text: "ok" } },
      { hook: "usage", payload: { usage: { totalTokens: 3 } } },
      { hook: "subagentStop", payload: { status: "finished", text: "ok" } },
    ];
    const counts = countRequestsFromRecords(records);
    assert.equal(counts.sdk_agent_runs, 1);
    assert.equal(counts.sdk_agent_runs_finished, 1);
    assert.equal(counts.sdk_agent_runs_error, 0);
    assert.equal(counts.usage_snapshots, 1);
    assert.equal(counts.sdk_request_events, 0);
  });

  it("buildReport includes per-model and overall request counts and renders them", () => {
    const tmp = mkdtempSync(join(tmpdir(), "mat-req-"));
    try {
      const runDir = join(tmp, "out-run");
      mkdirSync(join(runDir, "C01-P01"), { recursive: true });
      mkdirSync(join(runDir, "C01-P02"), { recursive: true });
      writeFileSync(
        join(runDir, "C01-P01", "capture.json"),
        JSON.stringify([
          { hook: "userPrompt", payload: { text: "one" } },
          { hook: "userPrompt", payload: { text: "one" } },
          { hook: "usage", payload: { usage: { totalTokens: 2 } } },
          { hook: "subagentStop", payload: { status: "finished" } },
        ]),
      );
      writeFileSync(
        join(runDir, "C01-P02", "capture.json"),
        JSON.stringify([
          { hook: "userPrompt", payload: { text: "two" } },
          { hook: "subagentStop", payload: { status: "error", text: "", transcript: [] } },
          { hook: "userPrompt", payload: { text: "two retry" } },
          { hook: "subagentStop", payload: { status: "error", text: "", transcript: [] } },
        ]),
      );
      const fromDir = countRequestsFromRunDir(runDir, {
        results: [{ id: "C01-P01", capture_complete: true }, { id: "C01-P02", capture_complete: false }],
      });
      assert.equal(fromDir.prompts, 2);
      assert.equal(fromDir.sdk_agent_runs, 3);
      assert.equal(fromDir.sdk_agent_runs_finished, 1);
      assert.equal(fromDir.sdk_agent_runs_error, 2);
      assert.equal(fromDir.source, "captures");

      const gemini = makeCodingDoc("gemini-4-neon", "trusted", [
        promptResult({ id: "C01-P01", category: "CODING_DEBUG", pass_fail: "pass" }),
        promptResult({ id: "C01-P02", category: "CODING_DEBUG", pass_fail: "fail", capture_complete: false }),
      ]);
      gemini.meta.run_dir = runDir;
      gemini.meta.incomplete_capture_ids = ["C01-P02"];
      gemini.summary.pass = 1;
      gemini.summary.fail = 1;
      gemini.summary.pass_rate = 0.5;

      const report = buildReport({
        docs: [gemini],
        sourcePaths: [join(tmp, "gemini.json")],
        title: "Request counts",
        notRun: [],
        notes: [],
      });
      const run = report.suites[0].runs[0];
      assert.equal(run.requests.prompts, 2);
      assert.equal(run.requests.sdk_agent_runs, 3);
      assert.equal(run.requests.sdk_agent_runs_finished, 1);
      assert.equal(run.requests.sdk_agent_runs_error, 2);
      assert.equal(report.requests.sdk_agent_runs, 3);
      assert.equal(report.requests.prompts, 2);
      assert.ok(report.request_count_definitions.sdk_agent_runs);
      const html = renderHtml(report);
      assert.match(html, /Request counts/);
      assert.match(html, /SDK agent runs/);
      assert.match(html, /Gemini 4 Neon/);
      assert.match(html, /subagentStop/);
      assert.ok(report.notes.some((note) => /bare subagentStop status=error/.test(note)));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
