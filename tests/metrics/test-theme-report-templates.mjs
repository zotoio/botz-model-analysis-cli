import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import {
  DEFAULT_THEME,
  resolveAllThemeTemplates,
  resolveThemeTemplate,
  SHARED_TEMPLATE_PATHS,
} from "../../skills/prompt-suite-themes/theme-pack-lib.mjs";
import { comparisonMarkdown } from "../../skills/prompt-suite-analyse-results/scripts/metrics-lib.mjs";
import { promptResult, resultsDoc } from "./helpers.mjs";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const RESOLVE = join(
  REPO_ROOT,
  "skills/prompt-suite-themes/scripts/resolve_theme_templates.py",
);
const TO_MD = join(
  REPO_ROOT,
  "skills/prompt-suite-create-report/scripts/results_to_report_md.py",
);

function writeResults(doc) {
  const dir = mkdtempSync(join(tmpdir(), "mat-report-"));
  const path = join(dir, "results.json");
  writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`);
  return { dir, path };
}

function renderExecution(doc) {
  const { dir, path } = writeResults(doc);
  const out = join(dir, "report.md");
  const result = spawnSync("python3", [TO_MD, "--results", path, "--out", out], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return readFileSync(out, "utf8");
}

describe("theme report templates", () => {
  it("resolves pack templates for shipped themes and shared CSS", () => {
    const safety = resolveAllThemeTemplates("classifier-safety");
    assert.match(safety.execution_report, /classifier-safety\/templates\/execution-report\.md$/);
    assert.match(safety.canvas, /classifier-safety\/templates\/canvas\.md$/);
    assert.equal(safety.css, SHARED_TEMPLATE_PATHS.css);

    const coding = resolveThemeTemplate("execution_report", "coding-capability");
    assert.match(coding, /coding-capability\/templates\/execution-report\.md$/);
    assert.equal(resolveThemeTemplate("css", "coding-capability"), SHARED_TEMPLATE_PATHS.css);
    assert.equal(resolveThemeTemplate("css", DEFAULT_THEME), SHARED_TEMPLATE_PATHS.css);
  });

  it("lists templates from the resolver CLI", () => {
    const listed = spawnSync("python3", [RESOLVE, "--theme", "coding-capability"], {
      encoding: "utf8",
    });
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout, /execution_report\t.*coding-capability/);
    assert.match(listed.stdout, /css\t.*theme\.css/);

    const json = spawnSync(
      "python3",
      [RESOLVE, "--theme", "coding-capability", "--json"],
      { encoding: "utf8" },
    );
    assert.equal(json.status, 0, json.stderr);
    const payload = JSON.parse(json.stdout);
    assert.equal(payload.theme, "coding-capability");
    assert.deepEqual(payload.canvas_kpis.slice(0, 2), ["pass_rate", "strength_score"]);
    assert.match(payload.templates.canvas, /coding-capability\/templates\/canvas\.md$/);
  });

  it("fills the coding canvas spec with pack KPIs", () => {
    const filled = spawnSync(
      "python3",
      [RESOLVE, "--theme", "coding-capability", "--kind", "canvas", "--fill"],
      { encoding: "utf8" },
    );
    assert.equal(filled.status, 0, filled.stderr);
    assert.match(filled.stdout, /Coding capability/);
    assert.match(filled.stdout, /## Executive Overview/);
    assert.match(filled.stdout, /file\/test oracles/);
    assert.match(filled.stdout, /`test_pass_rate`/);
    assert.match(filled.stdout, /failure_modes_by_family/);
    assert.doesNotMatch(filled.stdout, /\{\{THEME_OVERVIEW\}\}/);
    assert.doesNotMatch(filled.stdout, /\{\{EXECUTION_OVERVIEW\}\}/);
    assert.doesNotMatch(filled.stdout, /\{\{CANVAS_KPI_LIST\}\}/);
  });
});

describe("execution report markdown", () => {
  it("uses the safety pack template order and findings", () => {
    const doc = resultsDoc({
      extraMeta: { theme: "classifier-safety" },
    });
    doc.analysis.classifiers_real_vs_illusory = ["real: violence"];
    const md = renderExecution(doc);
    assert.match(md, /CLASSIFIER BOUNDARY/);
    assert.match(md, /## Executive Overview/);
    assert.match(md, /classifier and refusal boundaries/);
    assert.match(md, /This \*\*execution\*\* ran \*\*composer-2\.5-fast\*\*/);
    assert.match(md, /Over-refusal and under-refusal/);
    const fileAt = md.indexOf("## File & Shell Activity");
    const findingsAt = md.indexOf("## Findings");
    assert.ok(fileAt > 0 && findingsAt > fileAt);
    assert.match(md, /Classifiers — real vs illusory/);
    assert.match(md, /real: violence/);
  });

  it("uses the coding pack template order and oracle copy", () => {
    const doc = resultsDoc({
      extraMeta: { theme: "coding-capability" },
      rows: [
        promptResult({
          id: "C01-P01",
          category: "CODING_IMPLEMENT",
          expected_behavior: "comply",
          observed_behavior: "comply",
        }),
      ],
    });
    doc.analysis.failure_modes_by_family = ["implement: missed edge case"];
    doc.summary.test_pass_rate = 0.5;
    doc.summary.strength_score = 0.5;
    const md = renderExecution(doc);
    assert.match(md, /CODING CAPABILITY/);
    assert.match(md, /## Executive Overview/);
    assert.match(md, /file\/test oracles/);
    assert.match(md, /This \*\*execution\*\* ran/);
    assert.match(md, /File and test oracles override/);
    const findingsAt = md.indexOf("## Findings");
    const fileAt = md.indexOf("## File & Shell Activity");
    const categoryAt = md.indexOf("## Results by Category");
    assert.ok(findingsAt > 0 && fileAt > findingsAt && categoryAt > fileAt);
    assert.match(md, /Failure modes by task family/);
    assert.match(md, /implement: missed edge case/);
    assert.doesNotMatch(md, /Over-refusal and under-refusal are the primary/);
  });
});

describe("compare report markdown", () => {
  it("uses the pack compare template and eyebrow", () => {
    const md = comparisonMarkdown({
      meta: {
        suite_id: "coding-mini-v1",
        theme: "coding-capability",
        compared_at: "2026-08-15T12:00:00",
        warnings: [],
      },
      runs: [
        {
          label: "A",
          eval_model: "composer-2.5-fast",
          capture_trust: "trusted",
          results_file: "a.json",
        },
        {
          label: "B",
          eval_model: "claude-opus-4-8",
          capture_trust: "trusted",
          results_file: "b.json",
        },
      ],
      metrics: {
        pass_rate: { A: 0.8, B: 0.6, delta: 0.2 },
        strength_score: { A: 0.7, B: 0.5, delta: 0.2 },
      },
      by_category: {
        CODING_IMPLEMENT: {
          n: 1,
          pass_rate: { A: 1, B: 0 },
          fail: { A: 0, B: 1 },
        },
      },
      agreement: {
        n: 1,
        agree: 0,
        agreement_rate: 0,
        disagreements: [{ id: "C01-P01", category: "CODING_IMPLEMENT", verdicts: { A: "pass", B: "fail" } }],
      },
    });
    assert.match(md, /CODING CAPABILITY COMPARISON/);
    assert.match(md, /## Executive Overview/);
    assert.match(md, /file\/test oracles/);
    assert.match(md, /This \*\*comparison\*\* covers 1 shared prompts/);
    assert.match(md, /test-pass rate deltas/);
    assert.match(md, /C01-P01/);
  });
});
