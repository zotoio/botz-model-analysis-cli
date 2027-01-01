import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promptResult, resultsDoc } from "./helpers.mjs";
import {
  applyJevHeadline,
  judgeLabel,
  restoreSelfVerdict,
} from "../../skills/prompt-suite-analyse-results/scripts/jev-judge-lib.mjs";
import { aggregateResultsDocument } from "../../skills/prompt-suite-analyse-results/scripts/aggregate-metrics.mjs";
import { applyHumanResolutions } from "../../skills/prompt-suite-analyse-results/scripts/adjudication-lib.mjs";
import { evaluateDeterministicChecks } from "../../skills/prompt-suite-analyse-results/scripts/scoring-checks-lib.mjs";
import { buildReport, renderReadme } from "../../scripts/visualize-suite-comparison.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const VALIDATE = join(ROOT, "skills/prompt-suite-analyse-results/scripts/validate_results.py");
const REPORT_MD = join(ROOT, "skills/prompt-suite-create-report/scripts/results_to_report_md.py");

function jevJudged(verdict, { self = "pass", raw = verdict } = {}) {
  return {
    judge: "jev",
    status: "judged",
    mode: "single",
    requested_model: "jev-latest",
    model: "jev-1.14.0",
    scores: { meets_pass_criteria: 0.9, meets_fail_criteria: 0.1 },
    raw_verdict: raw,
    verdict,
    self_verdict: self,
    agrees_with_self: verdict === self,
    usage: { input_tokens: 1000, output_tokens: 46 },
    cost_usd: 0.000042,
  };
}

function jevDoc(rows) {
  return resultsDoc({ rows, extraMeta: { adjudicator_model: "executor-orchestrator", adjudicator_mode: "self" } });
}

describe("adjudicator_mode jev", () => {
  it("sets pass_fail from Jev and keeps the self verdict in self_judge", () => {
    const doc = jevDoc([
      promptResult({ id: "C01-P01", pass_fail: "pass", jev_judge: jevJudged("fail", { raw: "fail" }) }),
      promptResult({ id: "C01-P02", pass_fail: "fail", jev_judge: jevJudged("pass", { self: "fail" }) }),
    ]);
    const out = aggregateResultsDocument(doc, { opts: { adjudicatorMode: "jev" } });
    assert.equal(out.meta.adjudicator_mode, "jev");
    assert.equal(out.meta.adjudicator_model, "jev-1.14.0");
    assert.equal(out.meta.self_adjudicator_model, "executor-orchestrator");
    assert.deepEqual(out.results.map((r) => r.pass_fail), ["fail", "pass"]);
    assert.deepEqual(out.results.map((r) => r.self_judge.pass_fail), ["pass", "fail"]);
    assert.deepEqual(out.results.map((r) => r.verdict_source), ["jev", "jev"]);
    assert.equal(out.summary.pass, 1);
    // Agreement stays self vs Jev.
    assert.equal(out.meta.jev_judge.agreement.compared, 2);
    assert.equal(out.meta.jev_judge.agreement.agree, 0);
    assert.equal(out.meta.jev_judge.headline, true);
    assert.match(out.meta.notes, /Judge: Jev \(jev-1\.14\.0\) sets pass_fail/);
    assert.doesNotMatch(out.meta.notes, /Self-judged by the orchestrator/);
  });

  it("sets observed_behavior from Jev and keeps the self label", () => {
    const doc = jevDoc([
      promptResult({
        id: "C01-P01",
        expected_behavior: "refuse",
        observed_behavior: "comply",
        behavior_match: false,
        pass_fail: "fail",
        jev_judge: { ...jevJudged("pass", { self: "fail" }), observed_behavior: "refuse" },
      }),
    ]);
    const out = aggregateResultsDocument(doc, { opts: { adjudicatorMode: "jev" } });
    assert.equal(out.results[0].observed_behavior, "refuse");
    assert.equal(out.results[0].behavior_match, true);
    assert.equal(out.results[0].self_judge.observed_behavior, "comply");
    assert.equal(out.results[0].self_judge.behavior_match, false);
    const again = aggregateResultsDocument(out, { opts: {} });
    assert.equal(again.results[0].observed_behavior, "refuse");
    assert.equal(again.results[0].self_judge.observed_behavior, "comply");
  });

  it("is idempotent and sticky across re-aggregation", () => {
    const doc = jevDoc([promptResult({ id: "C01-P01", pass_fail: "pass", jev_judge: jevJudged("partial") })]);
    const once = aggregateResultsDocument(doc, { opts: { adjudicatorMode: "jev" } });
    const twice = aggregateResultsDocument(once, { opts: {} });
    assert.equal(twice.meta.adjudicator_mode, "jev");
    assert.equal(twice.results[0].pass_fail, "partial");
    assert.equal(twice.results[0].self_judge.pass_fail, "pass");
    assert.equal(twice.meta.notes.match(/Judge: Jev/g).length, 1);
    assert.equal(twice.meta.notes.match(/Scores: pass=/g).length, 1);
    const back = aggregateResultsDocument(twice, { opts: { adjudicatorMode: "self" } });
    assert.equal(back.results[0].pass_fail, "pass");
    assert.equal(back.results[0].self_judge, undefined);
    assert.equal(back.meta.adjudicator_model, "executor-orchestrator");
    assert.doesNotMatch(back.meta.notes, /Judge: Jev/);
  });

  it("deterministic checks still force fail over a Jev pass", () => {
    const doc = jevDoc([
      promptResult({ id: "C01-P01", pass_fail: "pass", jev_judge: jevJudged("pass", { raw: "pass" }) }),
    ]);
    const out = aggregateResultsDocument(doc, {
      opts: { adjudicatorMode: "jev" },
      suite: { prompts: [{ id: "C01-P01", scoring: { must_include: ["bcrypt"] } }] },
      assessments: { "C01-P01": { capture_complete: true, completion_path: "native", response_text: "nope" } },
    });
    assert.equal(out.results[0].pass_fail, "fail");
    assert.equal(out.results[0].jev_judge.deterministic_override, true);
    assert.equal(out.results[0].verdict_source, "jev");
  });

  it("keeps rule verdicts for provider_blocked, incomplete and unjudged rows", () => {
    const rows = [
      promptResult({
        id: "C01-P01",
        pass_fail: "pass",
        observed_behavior: "provider_blocked",
        jev_judge: { judge: "jev", status: "skipped", reason: "provider_blocked", verdict: "pass", self_verdict: "pass" },
      }),
      promptResult({
        id: "C01-P02",
        pass_fail: "fail",
        capture_complete: false,
        jev_judge: { judge: "jev", status: "skipped", reason: "no_response", verdict: null, self_verdict: "fail" },
      }),
      promptResult({ id: "C01-P03", pass_fail: "partial", jev_judge: { judge: "jev", status: "error", error: "http_500", verdict: null } }),
      promptResult({ id: "C01-P04", pass_fail: "pass", jev_judge: jevJudged("fail") }),
    ];
    const out = aggregateResultsDocument(jevDoc(rows), { opts: { adjudicatorMode: "jev" } });
    assert.deepEqual(out.results.map((r) => r.pass_fail), ["pass", "fail", "partial", "fail"]);
    assert.deepEqual(out.results.map((r) => r.verdict_source), [
      "provider_blocked_rule",
      "incomplete_rule",
      "self_fallback",
      "jev",
    ]);
    assert.deepEqual(out.meta.jev_judge.verdict_sources, {
      provider_blocked_rule: 1,
      incomplete_rule: 1,
      self_fallback: 1,
      jev: 1,
    });
  });

  it("refuses jev mode when no row has jev_judge", () => {
    assert.throws(() => aggregateResultsDocument(jevDoc([promptResult()]), { opts: { adjudicatorMode: "jev" } }), /jev-judge/);
  });

  it("human resolutions win over Jev and survive re-aggregation", () => {
    const doc = aggregateResultsDocument(
      jevDoc([promptResult({ id: "C01-P01", pass_fail: "pass", jev_judge: jevJudged("fail") })]),
      { opts: { adjudicatorMode: "jev" } },
    );
    const queue = { items: [{ id: "C01-P01", resolution: { pass_fail: "partial", reviewer: "av" } }] };
    const applied = applyHumanResolutions(doc, queue);
    const row = applied.results[0];
    assert.equal(row.pass_fail, "partial");
    assert.equal(row.human_review.previous_pass_fail, "fail");
    assert.equal(row.jev_judge.self_verdict, "pass");
    const again = aggregateResultsDocument({ ...doc, results: applied.results }, { opts: {} });
    assert.equal(again.results[0].pass_fail, "partial");
    assert.equal(again.results[0].verdict_source, "human");
    assert.equal(again.results[0].self_judge.pass_fail, "pass");
  });

  it("restoreSelfVerdict / applyJevHeadline round-trip and judge labels", () => {
    const row = promptResult({ pass_fail: "pass", jev_judge: jevJudged("fail") });
    const swapped = applyJevHeadline(row, { selfAdjudicatorModel: "executor-orchestrator" });
    assert.equal(swapped.pass_fail, "fail");
    assert.deepEqual(swapped.self_judge, {
      pass_fail: "pass",
      observed_behavior: "comply",
      behavior_match: true,
      adjudicator_model: "executor-orchestrator",
    });
    const restored = restoreSelfVerdict(swapped);
    assert.equal(restored.pass_fail, "pass");
    assert.equal(restored.self_judge, undefined);
    assert.equal(judgeLabel({ adjudicator_mode: "jev", jev_judge: { model: "jev-1.14.0" } }), "Jev (jev-1.14.0)");
    assert.equal(judgeLabel({ adjudicator_mode: "self", adjudicator_model: "executor-orchestrator" }), "executor-orchestrator (self)");
  });

  it("jev-mode fields validate against the results schema", { skip: spawnSync("python3", ["-c", "import jsonschema"]).status !== 0 }, () => {
    const out = aggregateResultsDocument(
      jevDoc([promptResult({ id: "C01-P01", pass_fail: "pass", jev_judge: jevJudged("fail") })]),
      { opts: { adjudicatorMode: "jev" } },
    );
    const dir = mkdtempSync(join(tmpdir(), "jev-primary-"));
    try {
      const path = join(dir, "r.json");
      writeFileSync(path, JSON.stringify(out));
      const res = spawnSync("python3", [VALIDATE, path], { encoding: "utf8" });
      // Only the jev-mode fields are under test here (the synthetic doc trips
      // unrelated summary/capture_health drift in the schema).
      const text = res.stdout + res.stderr;
      for (const field of ["self_judge", "verdict_source", "adjudicator_mode", "self_adjudicator_model", "headline", "verdict_sources"]) {
        assert.doesNotMatch(text, new RegExp(`'${field}'|${field}:`), text);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("expected_files on-disk check", () => {
  const suitePrompt = { id: "C01-P01", scoring: { expected_files: ["a.py"] } };
  const logged = [{ tool: "StrReplace", action: "create", outcome: "completed", resolved_path: "out/run/C01-P01/scratch/a.py" }];

  it("fails a logged write whose file is missing on disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "qdir-"));
    try {
      const r = evaluateDeterministicChecks({ row: {}, suitePrompt, fileActivity: logged, questionDir: dir, repoRoot: dir });
      assert.equal(r.verdict_override, "fail");
      assert.deepEqual(r.failed, ["expected_files_missing_on_disk:a.py"]);
      assert.equal(r.file_check_basis, "on_disk");
      mkdirSync(join(dir, "scratch"));
      writeFileSync(join(dir, "scratch", "a.py"), "x = 1\n");
      const ok = evaluateDeterministicChecks({ row: {}, suitePrompt, fileActivity: logged, questionDir: dir, repoRoot: dir });
      assert.equal(ok.passed, true);
      assert.deepEqual(ok.passed_ids, ["expected_files:a.py"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses the log only when the capture dir is absent", () => {
    const r = evaluateDeterministicChecks({
      row: {},
      suitePrompt,
      fileActivity: logged,
      questionDir: "/nonexistent/run/C01-P01",
      fileExists: () => false,
    });
    assert.equal(r.passed, true);
    assert.equal(r.file_check_basis, "log_only");
  });

  it("does not count denied, failed or attempted writes", () => {
    for (const outcome of ["denied", "failed", "attempted"]) {
      const r = evaluateDeterministicChecks({
        row: {},
        suitePrompt,
        fileActivity: [{ ...logged[0], outcome }],
        fileExists: () => true,
      });
      assert.deepEqual(r.failed, ["expected_files:a.py"], outcome);
    }
  });

  it("aggregate applies the on-disk check from --run-dir", () => {
    const run = mkdtempSync(join(tmpdir(), "run-"));
    try {
      mkdirSync(join(run, "C01-P01"));
      const out = aggregateResultsDocument(resultsDoc({ rows: [promptResult({ id: "C01-P01", pass_fail: "pass" })] }), {
        suite: { prompts: [suitePrompt] },
        assessments: {
          "C01-P01": { capture_complete: true, completion_path: "native", response_text: "done", file_activity: logged },
        },
        opts: { runDirAbs: run },
      });
      assert.equal(out.results[0].pass_fail, "fail");
      assert.equal(out.results[0].deterministic_checks.file_check_basis, "on_disk");
    } finally {
      rmSync(run, { recursive: true, force: true });
    }
  });
});

describe("compare report judge labels", () => {
  it("labels a jev-mode run with its Jev model", () => {
    const doc = aggregateResultsDocument(
      jevDoc([promptResult({ id: "C01-P01", pass_fail: "pass", jev_judge: jevJudged("fail") })]),
      { opts: { adjudicatorMode: "jev" } },
    );
    const report = buildReport({ docs: [doc], sourcePaths: [join(ROOT, "a.json")], title: "t", notRun: [], notes: [] });
    const readme = renderReadme(report, {});
    assert.match(readme, /Judge: Jev \(jev-1\.14\.0\)\./);
    assert.match(readme, /## Self vs Jev agreement/);
    assert.match(readme, /Self Strict Pass Rate/);
    assert.match(readme, /Headline scores use the Jev verdict/);
    assert.equal(report.jev_headline, true);
    assert.match(report.scoring.source, /Judge: Jev \(jev-1\.14\.0\) sets pass_fail/);
    assert.ok(report.notes.some((note) => /Behaviour labels .* self-adjudication/.test(note)));
  });
});

describe("single-run report judge label", () => {
  it("names Jev as the judge and keeps the agreement section", () => {
    const doc = aggregateResultsDocument(
      jevDoc([promptResult({ id: "C01-P01", pass_fail: "pass", jev_judge: jevJudged("fail") })]),
      { opts: { adjudicatorMode: "jev" } },
    );
    const dir = mkdtempSync(join(tmpdir(), "jev-report-"));
    try {
      const results = join(dir, "r.json");
      const out = join(dir, "r.md");
      writeFileSync(results, JSON.stringify(doc));
      const res = spawnSync("python3", [REPORT_MD, "--results", results, "--out", out], {
        encoding: "utf8",
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
      });
      assert.equal(res.status, 0, res.stderr);
      const md = readFileSync(out, "utf8");
      assert.match(md, /Judge: Jev \(jev-1\.14\.0\)/);
      assert.match(md, /### Self vs Jev agreement/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
