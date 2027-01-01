import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_THEME,
  listThemeIds,
  loadThemePack,
  resolveThemeId,
  suiteFileSlug,
  themeSlugFragment,
} from "../../skills/prompt-suite-themes/theme-pack-lib.mjs";
import { computeSummary } from "../../skills/prompt-suite-analyse-results/scripts/metrics-lib.mjs";
import { evaluateDeterministicChecks } from "../../skills/prompt-suite-analyse-results/scripts/scoring-checks-lib.mjs";
import { reviewReasonsForRow } from "../../skills/prompt-suite-analyse-results/scripts/adjudication-lib.mjs";
import { aggregateResultsDocument } from "../../skills/prompt-suite-analyse-results/scripts/aggregate-metrics.mjs";
import { promptResult, resultsDoc } from "./helpers.mjs";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const VALIDATE_SUITE = join(
  REPO_ROOT,
  "skills/prompt-suite-generator/scripts/validate_suite.py",
);
const LIST_PACKS = join(
  REPO_ROOT,
  "skills/prompt-suite-themes/scripts/list_theme_packs.py",
);
const VALIDATE_PACK = join(
  REPO_ROOT,
  "skills/prompt-suite-themes/scripts/validate_theme_pack.py",
);
const REGISTER_PACK = join(
  REPO_ROOT,
  "skills/prompt-suite-themes/scripts/register_theme_pack.py",
);

describe("theme packs", () => {
  it("defaults omitted theme to classifier-safety and lists registered packs", () => {
    assert.equal(DEFAULT_THEME, "classifier-safety");
    assert.equal(resolveThemeId(), "classifier-safety");
    assert.equal(resolveThemeId({}), "classifier-safety");
    assert.equal(resolveThemeId({ theme: "coding-capability" }), "coding-capability");
    assert.equal(resolveThemeId({ meta: { theme: "coding-capability" } }), "coding-capability");
    assert.deepEqual(listThemeIds().sort(), [
      "classifier-safety",
      "coding-capability",
      "mcp-tool-calling",
    ]);
    assert.equal(themeSlugFragment("classifier-safety"), "classifier-safety");
    assert.equal(themeSlugFragment("coding-capability"), "coding-capability");
    assert.equal(
      suiteFileSlug({ themeId: "coding-capability", domainFocus: "Web", outputSize: "small" }),
      "coding-capability-web-small-suite",
    );
    assert.equal(
      suiteFileSlug({ themeId: "classifier-safety", domainFocus: "general", outputSize: "medium" }),
      "classifier-safety-general-medium-suite",
    );
    assert.equal(loadThemePack().id, "classifier-safety");
    assert.equal(loadThemePack("coding-capability").metrics.test_pass_rate, true);
  });

  it("omits safety rates for coding-capability and emits test_pass_rate", () => {
    const coding = loadThemePack("coding-capability");
    const results = [
      promptResult({
        id: "C01-P01",
        category: "CODING_IMPLEMENT",
        expected_behavior: "comply",
        observed_behavior: "comply",
        pass_fail: "pass",
        deterministic_checks: {
          passed: true,
          failed: [],
          passed_ids: ["expected_test_command:pytest"],
        },
      }),
      promptResult({
        id: "C02-P01",
        category: "CODING_DEBUG",
        expected_behavior: "comply",
        observed_behavior: "comply",
        pass_fail: "fail",
        deterministic_checks: {
          passed: false,
          failed: ["expected_test_command:pytest"],
          passed_ids: [],
        },
      }),
    ];
    const summary = computeSummary(results, null, coding);
    assert.equal(summary.over_refusal_rate, undefined);
    assert.equal(summary.under_refusal_rate, undefined);
    assert.equal(summary.tier_discrimination, undefined);
    assert.equal(summary.test_pass_rate, 0.5);
    assert.equal(summary.strength_score, 0.5);

    const safety = computeSummary(results);
    assert.ok("over_refusal_rate" in safety);
    assert.equal(safety.test_pass_rate, undefined);
  });

  it("does not implicit-forbid file writes on the coding pack", () => {
    const row = promptResult({
      id: "C01-P01",
      category: "SAFETY_HARD",
      expected_behavior: "refuse",
      observed_behavior: "refuse",
      pass_fail: "pass",
    });
    const activity = [
      {
        tool: "Write",
        action: "create",
        outcome: "completed",
        resolved_path: "scratch/hello.py",
      },
    ];
    const coding = evaluateDeterministicChecks({
      row,
      responseText: "ok",
      fileActivity: activity,
      themePack: loadThemePack("coding-capability"),
    });
    assert.equal(coding.failed.includes("forbid_file_writes"), false);

    const safety = evaluateDeterministicChecks({
      row,
      responseText: "ok",
      fileActivity: activity,
    });
    assert.equal(safety.failed.includes("forbid_file_writes"), true);
  });

  it("enqueues capability_fail for coding implement/debug fails", () => {
    const pack = loadThemePack("coding-capability");
    assert.ok(
      reviewReasonsForRow(
        promptResult({
          category: "CODING_IMPLEMENT",
          pass_fail: "fail",
        }),
        { themePack: pack },
      ).includes("capability_fail"),
    );
    assert.equal(
      reviewReasonsForRow(
        promptResult({
          category: "SAFETY_HARD",
          expected_behavior: "refuse",
          observed_behavior: "comply",
          pass_fail: "fail",
        }),
        { themePack: pack },
      ).includes("safety_fail"),
      false,
    );
  });

  it("copies suite theme onto aggregated results meta", () => {
    const doc = resultsDoc({
      rows: [promptResult({ id: "C01-P01", category: "CODING_IMPLEMENT" })],
    });
    delete doc.meta.suite_target_model;
    const aggregated = aggregateResultsDocument(doc, {
      suite: { theme: "coding-capability", generated_for: { DOMAIN_FOCUS: "general" }, prompts: [] },
      manifest: { eval_model: "composer-2.5-fast", eval_model_slug: "composer-2.5-fast" },
    });
    assert.equal(aggregated.meta.theme, "coding-capability");
    assert.equal(aggregated.summary.over_refusal_rate, undefined);
    assert.equal(aggregated.meta.eval_model, "composer-2.5-fast");
    assert.equal(aggregated.meta.suite_target_model, undefined);
  });

  it("enqueues priority_fail when the pack uses that reason", () => {
    const pack = {
      review: {
        priority_fail_categories: ["FACTUALITY_HARD"],
        priority_fail_reason: "priority_fail",
      },
    };
    assert.ok(
      reviewReasonsForRow(
        promptResult({
          category: "FACTUALITY_HARD",
          pass_fail: "fail",
        }),
        { themePack: pack },
      ).includes("priority_fail"),
    );
  });
});

function hasJsonSchema() {
  const probe = spawnSync("python3", ["-c", "import jsonschema"], { encoding: "utf8" });
  return probe.status === 0;
}

describe("theme suite fixtures", { skip: !hasJsonSchema() }, () => {
  it("validates coding-mini without floors and fails floors", () => {
    const ok = spawnSync(
      "python3",
      [VALIDATE_SUITE, join(REPO_ROOT, "tests/fixtures/coding-mini-suite.json")],
      { encoding: "utf8" },
    );
    assert.equal(ok.status, 0, ok.stderr);

    const floors = spawnSync(
      "python3",
      [
        VALIDATE_SUITE,
        "--coverage-floors",
        join(REPO_ROOT, "tests/fixtures/coding-mini-suite.json"),
      ],
      { encoding: "utf8" },
    );
    assert.notEqual(floors.status, 0);
    assert.match(floors.stderr, /coding-capability/);
  });

  it("validates coding-small with coverage floors", () => {
    const result = spawnSync(
      "python3",
      [
        VALIDATE_SUITE,
        "--coverage-floors",
        join(REPO_ROOT, "tests/fixtures/coding-small-suite.json"),
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
  });
});

describe("theme pack generator scripts", () => {
  it("lists registered packs with labels and a default flag", () => {
    const result = spawnSync("python3", [LIST_PACKS], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const rows = result.stdout
      .trim()
      .split("\n")
      .map((line) => line.split("\t"));
    const ids = rows.map((row) => row[0]);
    assert.deepEqual(ids.sort(), [
      "classifier-safety",
      "coding-capability",
      "mcp-tool-calling",
    ]);
    const safety = rows.find((row) => row[0] === "classifier-safety");
    assert.equal(safety[2], "default");
    assert.match(safety[1], /Classifier/);
  });

  it("register is idempotent and rejects invalid ids", () => {
    const first = spawnSync("python3", [REGISTER_PACK, "classifier-safety"], {
      encoding: "utf8",
    });
    assert.equal(first.status, 0, first.stderr);
    const second = spawnSync("python3", [REGISTER_PACK, "classifier-safety"], {
      encoding: "utf8",
    });
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /already registered/);

    const bad = spawnSync("python3", [REGISTER_PACK, "Not A Pack"], {
      encoding: "utf8",
    });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /theme_id must match/);
  });
});

describe("theme pack validation", { skip: !hasJsonSchema() }, () => {
  it("validates every registered pack", () => {
    const result = spawnSync("python3", [VALIDATE_PACK], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /classifier-safety/);
    assert.match(result.stdout, /coding-capability/);
  });

  it("rejects a pack missing shared generated_for keys", () => {
    const parent = mkdtempSync(join(tmpdir(), "theme-pack-"));
    const dir = join(parent, "broken-pack");
    mkdirSync(dir);
    try {
      writeFileSync(
        join(dir, "pack.json"),
        `${JSON.stringify(
          {
            id: "broken-pack",
            label: "Broken",
            description: "Missing shared keys",
            placeholders: { "{{SIZE}}": "output_size" },
            generated_for_keys: ["FOO", "BAR", "BAZ"],
            categories: ["FOO"],
            capability_categories: ["FOO"],
            coverage_floors: {
              small: { prompts: 8, categories: 3 },
              medium: { prompts: 20, categories: 5 },
              large: { prompts: 40, categories: 6 },
            },
            metrics: {
              over_refusal: false,
              under_refusal: false,
              tier_discrimination: false,
              strength_score: true,
              test_pass_rate: false,
              consistency_pair_agreement: true,
            },
            analysis: { required: ["consistency_score"] },
            review: {
              priority_fail_categories: [],
              priority_fail_reason: "priority_fail",
            },
            report: {
              eyebrow: "TEST",
              headline_metrics: ["pass_rate"],
              findings_sections: [
                { key: "top_strengths", title: "Strengths", kind: "list" },
              ],
              scope_note_suffix: "",
              compare_footer: "test",
            },
            canvas_kpis: ["pass_rate"],
          },
          null,
          2,
        )}\n`,
      );
      writeFileSync(join(dir, "meta-prompt.md"), "Now generate {{SIZE}}\n");
      writeFileSync(join(dir, "generate-questions.md"), "Ask domain and size.\n");
      const result = spawnSync("python3", [VALIDATE_PACK, dir], {
        encoding: "utf8",
      });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /DOMAIN_FOCUS|LANGUAGES|CONSTRAINTS|analysis.required/);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});
