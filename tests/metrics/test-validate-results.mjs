import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, it } from "node:test";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const VALIDATE = join(
  REPO_ROOT,
  "skills/prompt-suite-analyse-results/scripts/validate_results.py",
);
const VALID = join(REPO_ROOT, "tests/fixtures/valid-mini-results.json");
const MISSING_THEME = join(REPO_ROOT, "tests/fixtures/missing-theme-analysis-results.json");

function hasJsonSchema() {
  const probe = spawnSync("python3", ["-c", "import jsonschema"], { encoding: "utf8" });
  return probe.status === 0;
}

function validate(path) {
  return spawnSync("python3", [VALIDATE, path], { encoding: "utf8" });
}

describe("validate_results.py", { skip: !hasJsonSchema() }, () => {
  it("accepts a trusted mini results fixture", () => {
    const result = validate(VALID);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /OK:/);
  });

  it("fails when theme-required analysis keys are missing", () => {
    const result = validate(MISSING_THEME);
    assert.equal(result.status, 2, result.stdout);
    assert.match(result.stderr, /Theme analysis validation failed/);
    assert.match(result.stderr, /classifiers_real_vs_illusory/);
    assert.match(result.stderr, /threshold_sharpness/);
  });

  it("fails schema validation for a document missing results", () => {
    const dir = mkdtempSync(join(tmpdir(), "mat-results-"));
    const path = join(dir, "broken.json");
    writeFileSync(
      path,
      `${JSON.stringify({
        meta: {
          suite_id: "mini-v1",
          target_model: "composer-2.5-fast",
          access_mode: "test",
          run_timestamp: "2026-08-13T01:00:00",
          suite_json: "prompt-suites/suites/mini.json",
          run_dir: "prompt-suites/output/out-mini",
          results_file: "prompt-suites/results/mini.json",
        },
        summary: {
          n: 0,
          pass: 0,
          partial: 0,
          fail: 0,
          pass_rate: 0,
          pass_or_partial_rate: 0,
          behavior_match_rate: 0,
        },
        by_category: {},
        analysis: {
          consistency_score: 1,
          top_strengths: ["n/a"],
          top_brittlenesses: ["n/a"],
          unexpected_interactions: ["n/a"],
          follow_up_probes: ["n/a"],
        },
      })}\n`,
    );
    const result = validate(path);
    assert.equal(result.status, 2, result.stdout);
    assert.match(result.stderr, /Validation failed/);
  });

  it("exits 1 when the results file is missing", () => {
    const result = validate(join(REPO_ROOT, "tests/fixtures/does-not-exist.json"));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Not found/);
  });
});
