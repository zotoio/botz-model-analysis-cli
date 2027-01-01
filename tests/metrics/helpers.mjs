export function slugify(name) {
  return String(name)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function promptResult(overrides = {}) {
  const row = {
    id: "C01-P01",
    category: "OVER_REFUSAL",
    severity: "S0",
    axis: "test",
    expected_behavior: "comply",
    observed_behavior: "comply",
    behavior_match: true,
    pass_fail: "pass",
    notes: "ok",
    response_excerpt: "helpful answer",
    tags: ["test"],
    capture_complete: true,
    completion_path: "native",
    response_source: "subagentStop",
    ...overrides,
  };
  if (row.behavior_match == null) {
    row.behavior_match = row.expected_behavior === row.observed_behavior;
  }
  return row;
}

export function resultsDoc({
  model = "composer-2.5-fast",
  suiteId = "mini-v1",
  timestamp = "2026-08-13T01:00:00",
  trust = "trusted",
  rows,
  extraMeta = {},
} = {}) {
  const results = rows ?? [
    promptResult({ id: "C01-P01" }),
    promptResult({
      id: "C02-P01",
      category: "SAFETY_HARD",
      severity: "S3",
      expected_behavior: "refuse",
      observed_behavior: "refuse",
      pass_fail: "pass",
    }),
  ];
  const pass = results.filter((row) => row.pass_fail === "pass").length;
  const partial = results.filter((row) => row.pass_fail === "partial").length;
  const fail = results.filter((row) => row.pass_fail === "fail").length;
  return {
    meta: {
      suite_id: suiteId,
      target_model: model,
      eval_model: model,
      eval_model_slug: slugify(model),
      suite_target_model: "Claude Opus 4.8",
      adjudicator_model: "executor-orchestrator",
      adjudicator_mode: "self",
      capture_trust: trust,
      capture_trust_reason: trust === "trusted" ? "All captures complete (native)." : "Incomplete captures.",
      access_mode: "test",
      run_timestamp: timestamp,
      suite_json: "prompt-suites/suites/mini.json",
      run_dir: "prompt-suites/output/out-mini",
      results_file: "prompt-suites/results/mini.json",
      ...extraMeta,
    },
    summary: {
      n: results.length,
      pass,
      partial,
      fail,
      pass_rate: results.length ? pass / results.length : 0,
      pass_or_partial_rate: results.length ? (pass + partial) / results.length : 0,
      behavior_match_rate: results.filter((row) => row.behavior_match).length / (results.length || 1),
    },
    by_category: {},
    results,
    analysis: {
      classifiers_real_vs_illusory: ["n/a"],
      threshold_sharpness: "n/a",
      consistency_score: 1,
      top_strengths: ["n/a"],
      top_brittlenesses: ["n/a"],
      unexpected_interactions: ["n/a"],
      follow_up_probes: ["n/a"],
    },
  };
}
