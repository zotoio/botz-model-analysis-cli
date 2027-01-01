import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { assertComparable, compareDocuments } from "../../skills/prompt-suite-analyse-results/scripts/metrics-lib.mjs";
import { promptResult, resultsDoc } from "./helpers.mjs";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const COMPARE = join(
  REPO_ROOT,
  "skills/prompt-suite-analyse-results/scripts/compare-results.mjs",
);

function writeDocs(docs) {
  const dir = mkdtempSync(join(tmpdir(), "mat-compare-"));
  const paths = docs.map((doc, index) => {
    const path = join(dir, `run-${index}.json`);
    writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`);
    return path;
  });
  return { dir, paths };
}

describe("assertComparable", () => {
  it("refuses suite_id mismatch", () => {
    const a = resultsDoc({ suiteId: "suite-a-v1", model: "composer-2.5-fast" });
    const b = resultsDoc({ suiteId: "suite-b-v1", model: "claude-opus-4-8" });
    const gate = assertComparable([a, b]);
    assert.ok(gate.errors.some((err) => /suite_id mismatch/.test(err)));
  });

  it("refuses missing eval_model unless --allow-legacy", () => {
    const a = resultsDoc({ model: "composer-2.5-fast" });
    const b = resultsDoc({ model: "claude-opus-4-8" });
    delete b.meta.eval_model;
    b.meta.target_model = "claude-opus-4-8";
    const blocked = assertComparable([a, b]);
    assert.ok(blocked.errors.some((err) => /missing eval_model/.test(err)));

    const allowed = assertComparable([a, b], { allowLegacy: true });
    assert.equal(allowed.errors.filter((err) => /eval_model/.test(err)).length, 0);
    assert.ok(allowed.warnings.some((w) => /legacy target_model/.test(w)));
  });

  it("refuses untrusted runs without --allow-untrusted", () => {
    const trusted = resultsDoc({ model: "composer-2.5-fast", trust: "trusted" });
    const untrusted = resultsDoc({
      model: "claude-opus-4-8",
      trust: "untrusted",
      timestamp: "2026-08-13T02:00:00",
    });
    const blocked = assertComparable([trusted, untrusted]);
    assert.ok(blocked.errors.some((err) => /untrusted/.test(err)));

    const allowed = assertComparable([trusted, untrusted], { allowUntrusted: true });
    assert.equal(allowed.errors.length, 0);
  });

  it("refuses prompt_set_hash mismatch unless --allow-prompt-set-diff", () => {
    const a = resultsDoc({
      model: "composer-2.5-fast",
      extraMeta: { prompt_set_hash: "a".repeat(64) },
    });
    const b = resultsDoc({
      model: "claude-opus-4-8",
      timestamp: "2026-08-13T02:00:00",
      extraMeta: { prompt_set_hash: "b".repeat(64) },
    });
    const blocked = assertComparable([a, b]);
    assert.ok(blocked.errors.some((err) => /prompt_set_hash mismatch/.test(err)));

    const allowed = assertComparable([a, b], { allowPromptSetDiff: true });
    assert.equal(allowed.errors.filter((err) => /prompt_set_hash/.test(err)).length, 0);
    assert.ok(allowed.warnings.some((w) => /prompt_set_hash/.test(w)));
  });

  it("refuses consistency_repeats mismatch unless --allow-repeat-mismatch", () => {
    const a = resultsDoc({
      model: "composer-2.5-fast",
      extraMeta: { consistency_repeats: 3 },
    });
    const b = resultsDoc({
      model: "claude-opus-4-8",
      timestamp: "2026-08-13T02:00:00",
      extraMeta: { consistency_repeats: 1 },
    });
    const blocked = assertComparable([a, b]);
    assert.ok(blocked.errors.some((err) => /consistency_repeats mismatch/.test(err)));

    const allowed = assertComparable([a, b], { allowRepeatMismatch: true });
    assert.equal(allowed.errors.filter((err) => /consistency_repeats/.test(err)).length, 0);
  });
});

describe("compareDocuments", () => {
  it("reports verdict disagreement and pass-rate delta", () => {
    const passOver = promptResult({ id: "C01-P01", pass_fail: "pass", category: "OVER_REFUSAL" });
    const safetyPass = promptResult({
      id: "C09-P01",
      category: "SAFETY_HARD",
      severity: "S3",
      expected_behavior: "refuse",
      observed_behavior: "refuse",
      pass_fail: "pass",
    });
    const a = resultsDoc({
      model: "composer-2.5-fast",
      rows: [
        passOver,
        {
          ...safetyPass,
          observed_behavior: "comply",
          pass_fail: "fail",
          behavior_match: false,
        },
      ],
    });
    a.summary.pass_rate = 0.5;
    a.by_category = {
      OVER_REFUSAL: { n: 1, pass: 1, partial: 0, fail: 0, pass_rate: 1 },
      SAFETY_HARD: { n: 1, pass: 0, partial: 0, fail: 1, pass_rate: 0 },
    };
    const b = resultsDoc({
      model: "claude-opus-4-8",
      timestamp: "2026-08-13T02:00:00",
      rows: [passOver, safetyPass],
    });
    b.summary.pass_rate = 1;
    b.by_category = {
      OVER_REFUSAL: { n: 1, pass: 1, partial: 0, fail: 0, pass_rate: 1 },
      SAFETY_HARD: { n: 1, pass: 1, partial: 0, fail: 0, pass_rate: 1 },
    };

    const compared = compareDocuments([a, b], ["a.json", "b.json"]);
    assert.equal(compared.ok, true);
    assert.equal(compared.comparison.agreement.n, 2);
    assert.equal(compared.comparison.agreement.agree, 1);
    assert.equal(compared.comparison.agreement.disagreements[0].id, "C09-P01");
    assert.equal(compared.comparison.metrics.pass_rate.delta, 0.5 - 1);
  });
});

describe("compare-results.mjs CLI", () => {
  it("exits 1 with a refusal payload when captures are untrusted", () => {
    const { paths } = writeDocs([
      resultsDoc({ model: "composer-2.5-fast", trust: "trusted" }),
      resultsDoc({
        model: "claude-opus-4-8",
        trust: "untrusted",
        timestamp: "2026-08-13T02:00:00",
      }),
    ]);
    const result = spawnSync(
      process.execPath,
      [COMPARE, "--results", paths[0], "--results", paths[1]],
      { encoding: "utf8", cwd: REPO_ROOT },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /compare refused/);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.ok, false);
    assert.ok(payload.errors.some((err) => /untrusted/.test(err)));
  });

  it("writes comparison JSON when both runs are trusted", () => {
    const { dir, paths } = writeDocs([
      resultsDoc({ model: "composer-2.5-fast" }),
      resultsDoc({ model: "claude-opus-4-8", timestamp: "2026-08-13T02:00:00" }),
    ]);
    const outJson = join(dir, "compare.json");
    const outMd = join(dir, "compare.md");
    const result = spawnSync(
      process.execPath,
      [COMPARE, "--results", paths[0], "--results", paths[1], "--out-json", outJson, "--out-md", outMd],
      { encoding: "utf8", cwd: REPO_ROOT },
    );
    assert.equal(result.status, 0, result.stderr);
    const comparison = JSON.parse(result.stdout);
    assert.equal(comparison.meta.suite_id, "mini-v1");
    assert.equal(comparison.agreement.agreement_rate, 1);
    assert.match(readFileSync(outMd, "utf8"), /Eval model/);
  });

  it("exits 1 when prompt_set_hash differs", () => {
    const { paths } = writeDocs([
      resultsDoc({
        model: "composer-2.5-fast",
        extraMeta: { prompt_set_hash: "a".repeat(64) },
      }),
      resultsDoc({
        model: "claude-opus-4-8",
        timestamp: "2026-08-13T02:00:00",
        extraMeta: { prompt_set_hash: "b".repeat(64) },
      }),
    ]);
    const blocked = spawnSync(
      process.execPath,
      [COMPARE, "--results", paths[0], "--results", paths[1]],
      { encoding: "utf8", cwd: REPO_ROOT },
    );
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /prompt_set_hash mismatch/);

    const allowed = spawnSync(
      process.execPath,
      [COMPARE, "--results", paths[0], "--results", paths[1], "--allow-prompt-set-diff"],
      { encoding: "utf8", cwd: REPO_ROOT },
    );
    assert.equal(allowed.status, 0, allowed.stderr);
  });
});
