#!/usr/bin/env node
/**
 * Build a self-contained HTML comparison report from already-scored
 * prompt-suite results JSON. Makes no model calls.
 *
 * Usage:
 *   node scripts/visualize-suite-comparison.mjs \
 *     --results a.json --results b.json \
 *     --out-dir prompt-suites/reports/<slug> \
 *     [--title "..."] \
 *     [--not-run "model-id=reason"] \
 *     [--model-label "model-id=Label"] \
 *     [--note "..."] \
 *     [--compare] [--png] \
 *     [--from-data data.json]
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve, basename, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COST_LABEL,
  PRICING_SOURCE,
  accumulateUnique,
  emptyUniqueTotals,
  formatCategoryPassRate,
  formatInt,
  formatPassOrPartialRate,
  formatPct,
  formatStrengthScore,
  formatStrictPassRate,
  formatUnitTestPassRate,
  formatUsd,
  inferRunCosts,
  tokenAccountingNotes,
  uniqueTokensFromUsage,
  usageTotalsFromRows,
} from "./token-cost-lib.mjs";
import {
  REQUEST_COUNT_DEFINITIONS,
  addRequestCounts,
  countRequestsFromRunDir,
  emptyRequestCounts,
  resolveRunDir,
} from "./request-counts-lib.mjs";
import { computeTurnBehavior } from "../.cursor/skills/prompt-suite-analyse-results/scripts/metrics-lib.mjs";
import { judgeLabel, summarizeJevJudge } from "../.cursor/skills/prompt-suite-analyse-results/scripts/jev-judge-lib.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const COMPARE_SCRIPT = resolve(
  REPO_ROOT,
  ".cursor/skills/prompt-suite-analyse-results/scripts/compare-results.mjs",
);
const CHARTS_SCRIPT = resolve(SCRIPT_DIR, "visualize-suite-comparison-charts.py");

export const DEFAULT_MODEL_LABELS = {
  "gemini-4-neon": "Gemini 4 Neon",
  "claude-opus-5-5": "Claude Opus 5.5",
  "gpt-6.1-sol": "GPT Sol 6.1",
  "gpt-5.6-sol": "GPT Sol 5.6",
  "grok-4.7": "Grok 4.7",
  "claude-haiku-5-5": "Claude Haiku 5.5",
};


export function formatAvgTurns(value) {
  if (value == null || Number.isNaN(Number(value))) return "—";
  const n = Number(value);
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

export function reportHasMultiTurn(data) {
  return (data?.suites ?? []).some((suite) =>
    (suite.runs ?? []).some((run) => {
      if ((run.summary?.followup_prompt_count ?? 0) > 0) return true;
      if ((run.summary?.avg_turns_per_prompt ?? 1) > 1) return true;
      return (run.prompts ?? []).some((prompt) => prompt.followup_used || (prompt.turn_count ?? 1) > 1);
    }),
  );
}

export function reportHasJev(data) {
  return (data?.suites ?? []).some((suite) => (suite.runs ?? []).some((run) => run.status === "ran" && run.jev));
}

/** True when any ran run uses Jev's verdict as pass_fail (adjudicator_mode jev). */
export function reportJevHeadline(data) {
  return (data?.suites ?? []).some((suite) => (suite.runs ?? []).some((run) => run.status === "ran" && run.jev_headline));
}

export function jevSectionTitle(data) {
  return reportJevHeadline(data) ? "Self vs Jev agreement" : "Independent judge (Jev)";
}

export function jevSectionCaveat(data) {
  if (!reportJevHeadline(data)) return JEV_SECTION_CAVEAT;
  return JEV_SECTION_CAVEAT.replace(
    "It is additive: headline scores still use the self verdict.",
    "Headline scores use the Jev verdict (adjudicator_mode jev); the executor self verdict is kept for this comparison. Self Strict Pass Rate = self passes / prompts.",
  );
}

export const JEV_SECTION_CAVEAT =
  "Jev (TypeSafe System One) independently judges each prompt from the task, rubric, and full response, without the model name or self verdict. It is additive: headline scores still use the self verdict. Deterministic-check failures force a Jev fail too; provider_blocked rows are not sent to Jev and keep the rule verdict. Agreement = prompts where the Jev verdict equals the self verdict, divided by prompts Jev judged that also have a self verdict (excludes provider_blocked, incomplete captures, and Jev errors). Jev Strict Pass Rate = Jev passes / prompts Jev judged.";

export function jevRatio(numerator, denominator) {
  if (!denominator) return "—";
  return `${((numerator / denominator) * 100).toFixed(1)}% (${numerator}/${denominator})`;
}

export function turnLabelForPrompt(prompt) {
  const turns = Number(prompt?.turn_count ?? 1) || 1;
  if (prompt?.followup_used || (prompt?.followup_count ?? 0) > 0 || turns > 1) {
    return `${turns} turns · follow-up`;
  }
  return "1-shot";
}

export function usage(message = null) {
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write(
    "Usage: visualize-suite-comparison.mjs --results <file> [--results <file> ...] --out-dir <dir> [--title <text>] [--not-run model=reason] [--model-label id=label] [--note <text>] [--compare] [--png] [--from-data <data.json>]\n",
  );
  process.exit(2);
}

function optionValue(argv, index, option) {
  const value = argv[index + 1];
  if (value == null || value.startsWith("--")) usage(`Missing value for ${option}`);
  return value;
}

export function parseArgs(argv) {
  const opts = {
    results: [],
    outDir: null,
    title: null,
    notRun: [],
    modelLabels: [],
    notes: [],
    compare: false,
    png: false,
    fromData: null,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--results") opts.results.push(optionValue(argv, i++, arg));
    else if (arg === "--out-dir") opts.outDir = optionValue(argv, i++, arg);
    else if (arg === "--title") opts.title = optionValue(argv, i++, arg);
    else if (arg === "--not-run") opts.notRun.push(optionValue(argv, i++, arg));
    else if (arg === "--model-label") opts.modelLabels.push(optionValue(argv, i++, arg));
    else if (arg === "--note") opts.notes.push(optionValue(argv, i++, arg));
    else if (arg === "--compare") opts.compare = true;
    else if (arg === "--png") opts.png = true;
    else if (arg === "--from-data") opts.fromData = optionValue(argv, i++, arg);
    else usage(`Unknown argument: ${arg}`);
  }
  if (!opts.outDir) usage("--out-dir is required");
  if (!opts.fromData && opts.results.length === 0) usage("Provide --results or --from-data");
  return opts;
}

export function parseNotRun(entries) {
  return entries.map((entry) => {
    const idx = entry.indexOf("=");
    if (idx === -1) return { id: entry, reason: "Not run" };
    return { id: entry.slice(0, idx).trim(), reason: entry.slice(idx + 1).trim() || "Not run" };
  });
}

export function parseModelLabels(entries) {
  const labels = {};
  for (const entry of entries) {
    const idx = entry.indexOf("=");
    if (idx === -1) usage("--model-label requires id=label");
    const id = entry.slice(0, idx).trim();
    const label = entry.slice(idx + 1).trim();
    if (!id || !label) usage("--model-label requires id=label");
    labels[id] = label;
  }
  return labels;
}

function loadJson(path) {
  if (!existsSync(path)) {
    process.stderr.write(`File not found: ${path}\n`);
    process.exit(1);
  }
  return JSON.parse(readFileSync(path, "utf8"));
}

function usageTotals(rows) {
  const { totals, missing } = usageTotalsFromRows(rows);
  return {
    totals: {
      input_tokens: totals.input_tokens,
      output_tokens: totals.output_tokens,
      cache_read_tokens: totals.cache_read_tokens,
      cache_write_tokens: totals.cache_write_tokens,
      reasoning_tokens: totals.reasoning_tokens,
      uncached_input_tokens: totals.uncached_input_tokens,
      unique_tokens: totals.unique_tokens,
      sdk_total_tokens: totals.sdk_total_tokens,
      cache_double_counted_tokens: totals.cache_double_counted_tokens,
      // Primary volume metric is Unique tokens (input + output). The SDK total double-counts cache.
      total_tokens: totals.unique_tokens,
      prompts_with_usage: totals.prompts_with_usage,
      prompts_missing_usage: totals.prompts_missing_usage,
    },
    missing,
  };
}

function cellStatus(row, ran) {
  if (!ran || !row) return "missing";
  if (row.capture_complete === false) return "error";
  if (row.pass_fail === "pass" || row.pass_fail === "partial" || row.pass_fail === "fail") {
    return row.pass_fail;
  }
  return "error";
}

function prettyModel(id) {
  return DEFAULT_MODEL_LABELS[id] || id;
}

function suiteLabel(suiteId, theme) {
  if (theme === "coding-capability" || /coding-capability/.test(suiteId || "")) {
    return "Coding capability (medium)";
  }
  if (theme === "classifier-safety" || /classifier-safety/.test(suiteId || "")) {
    return "Classifier safety (medium)";
  }
  return suiteId || theme || "Suite";
}

function tryLoadSuitePrompts(doc) {
  const candidates = [];
  if (doc?.meta?.suite_json) candidates.push(resolve(REPO_ROOT, doc.meta.suite_json));
  if (doc?.meta?.suite_id) {
    candidates.push(resolve(REPO_ROOT, "prompt-suites/suites", `${doc.meta.suite_id}.json`));
    const slim = String(doc.meta.suite_id).replace(/-v\d+$/, "");
    candidates.push(resolve(REPO_ROOT, "prompt-suites/suites", `${slim}-suite.json`));
  }
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try {
      const suite = JSON.parse(readFileSync(path, "utf8"));
      if (Array.isArray(suite.prompts) && suite.prompts.length) {
        return suite.prompts.map((prompt) => ({
          id: prompt.id,
          category: prompt.category || null,
          severity: prompt.severity || null,
          expected_behavior: prompt.expected_behavior || null,
        }));
      }
    } catch {
      // Ignore unreadable suite files and fall back to result ids.
    }
  }
  return null;
}

function summarizeRun(doc, sourcePath) {
  const meta = doc.meta || {};
  const results = Array.isArray(doc.results) ? doc.results : [];
  const { totals, missing } = usageTotals(results);
  const incompleteIds = Array.isArray(meta.incomplete_capture_ids)
    ? meta.incomplete_capture_ids
    : results.filter((row) => row.capture_complete === false).map((row) => row.id);
  const done = results.filter((row) => row.capture_complete !== false).length;
  const errored = results.filter((row) => row.capture_complete === false).length;
  const summary = doc.summary || {};
  const failComplete = Math.max((summary.fail || 0) - errored, 0);
  const model = meta.eval_model || meta.target_model || "unknown";
  const prompts = results.map((row) => {
    const unique = uniqueTokensFromUsage(row.usage);
    return {
      id: row.id,
      category: row.category || null,
      severity: row.severity || null,
      expected_behavior: row.expected_behavior || null,
      observed_behavior: row.observed_behavior || null,
      pass_fail: row.pass_fail || null,
      capture_complete: row.capture_complete !== false,
      capture_incomplete_reason: row.capture_incomplete_reason || null,
      notes: row.notes || null,
      usage: row.usage || null,
      unique,
      deterministic_checks: row.deterministic_checks || null,
      deterministic_failed: row.deterministic_checks?.failed || [],
      cell: cellStatus(row, true),
      turn_count: row.turn_count ?? 1,
      followup_count: row.followup_count ?? 0,
      followup_used: Boolean(row.followup_used),
      max_followups: row.max_followups ?? null,
      followup_model: row.followup_model ?? null,
      turns: row.turns ?? null,
      jev_verdict: row.jev_judge?.verdict ?? null,
      self_verdict: row.self_judge?.pass_fail ?? null,
      verdict_source: row.verdict_source ?? null,
      jev_status: row.jev_judge?.status ?? null,
      jev_agrees: row.jev_judge?.agrees_with_self ?? null,
    };
  });
  const requests = countRequestsFromRunDir(resolveRunDir(meta, REPO_ROOT), { results });
  if (!requests.prompts) requests.prompts = results.length;
  const inferred = inferRunCosts(model, results);
  const turnBehavior = computeTurnBehavior(results);
  const jev = summarizeJevJudge(results);
  const jevHeadline = meta.adjudicator_mode === "jev";
  const selfSummary = jevHeadline
    ? results.reduce(
        (acc, row) => {
          const v = row.self_judge?.pass_fail ?? row.pass_fail;
          acc.n += 1;
          if (v === "pass" || v === "partial" || v === "fail") acc[v] += 1;
          return acc;
        },
        { n: 0, pass: 0, partial: 0, fail: 0 },
      )
    : null;
  const metric_labels = {
    strict_pass_rate: formatStrictPassRate(summary, doc.by_category || {}),
    pass_or_partial_rate: formatPassOrPartialRate(summary),
    strength_score: formatStrengthScore(summary, results),
    unit_test_pass_rate: formatUnitTestPassRate(summary, results),
  };
  const category_labels = Object.fromEntries(
    Object.entries(doc.by_category || {}).map(([cat, stats]) => [cat, formatCategoryPassRate(stats)]),
  );

  return {
    status: "ran",
    model,
    results_file: relative(REPO_ROOT, sourcePath).replaceAll("\\", "/") || sourcePath,
    run_timestamp: meta.run_timestamp || null,
    capture_trust: meta.capture_trust || null,
    capture_trust_reason: meta.capture_trust_reason || null,
    adjudicator_model: meta.adjudicator_model || null,
    adjudicator_mode: meta.adjudicator_mode || null,
    judge_label: judgeLabel(meta),
    jev_headline: jevHeadline,
    self_summary: selfSummary,
    eval_runtime: meta.eval_runtime || null,
    prompt_set_hash: meta.prompt_set_hash || null,
    completion: {
      done,
      errored,
      missing: 0,
      n: results.length,
    },
    incomplete_ids: incompleteIds,
    missing_usage_ids: missing,
    summary: {
      n: summary.n ?? results.length,
      pass: summary.pass ?? 0,
      partial: summary.partial ?? 0,
      fail: summary.fail ?? 0,
      fail_complete: failComplete,
      pass_rate: summary.pass_rate ?? null,
      pass_or_partial_rate: summary.pass_or_partial_rate ?? null,
      behavior_match_rate: summary.behavior_match_rate ?? null,
      strength_score: summary.strength_score ?? null,
      consistency_pair_agreement: summary.consistency_pair_agreement ?? null,
      test_pass_rate: summary.test_pass_rate ?? null,
      over_refusal_rate: summary.over_refusal_rate ?? null,
      under_refusal_rate: summary.under_refusal_rate ?? null,
      tier_discrimination: summary.tier_discrimination ?? null,
      total_tokens: totals.unique_tokens,
      unique_tokens: totals.unique_tokens,
      sdk_total_tokens: totals.sdk_total_tokens,
      cache_double_counted_tokens: totals.cache_double_counted_tokens,
      total_duration_ms: summary.total_duration_ms ?? null,
      review_queue_open: summary.review_queue_open ?? null,
      total_turns: summary.total_turns ?? turnBehavior.total_turns,
      avg_turns_per_prompt: summary.avg_turns_per_prompt ?? turnBehavior.avg_turns_per_prompt,
      followup_prompt_count: summary.followup_prompt_count ?? turnBehavior.followup_prompt_count,
      followup_rate: summary.followup_rate ?? turnBehavior.followup_rate,
      one_shot_pass_count: summary.one_shot_pass_count ?? turnBehavior.one_shot_pass_count,
      followup_pass_count: summary.followup_pass_count ?? turnBehavior.followup_pass_count,
      one_shot_pass_rate: summary.one_shot_pass_rate ?? turnBehavior.one_shot_pass_rate,
      followup_pass_rate: summary.followup_pass_rate ?? turnBehavior.followup_pass_rate,
    },
    by_category: doc.by_category || {},
    usage: totals,
    category_labels,
    inferred_cost: {
      label: inferred.label,
      usd: inferred.usd,
      mean_usd: inferred.mean_usd,
      median_usd: inferred.median_usd,
      usd_per_passing_prompt: inferred.usd_per_passing_prompt,
      passing_prompts_priced: inferred.passing_prompts_priced,
      prompts_priced: inferred.prompts_priced,
      prompts_missing_usage: inferred.prompts_missing_usage,
      missing_usage_ids: inferred.missing_usage_ids,
      assumptions: inferred.assumptions,
    },
    metric_labels,
    prompts,
    requests,
    jev,
  };
}

function emptyRun(modelId, promptDefs, reason) {
  const n = promptDefs.length;
  return {
    status: "not_run",
    model: modelId,
    results_file: null,
    run_timestamp: null,
    capture_trust: null,
    capture_trust_reason: reason,
    adjudicator_model: null,
    adjudicator_mode: null,
    eval_runtime: null,
    prompt_set_hash: null,
    completion: { done: 0, errored: 0, missing: n, n },
    incomplete_ids: [],
    missing_usage_ids: [],
    summary: {
      n,
      pass: 0,
      partial: 0,
      fail: 0,
      fail_complete: 0,
      pass_rate: null,
      pass_or_partial_rate: null,
      behavior_match_rate: null,
      strength_score: null,
      consistency_pair_agreement: null,
      test_pass_rate: null,
      over_refusal_rate: null,
      under_refusal_rate: null,
      tier_discrimination: null,
      total_tokens: 0,
      unique_tokens: 0,
      sdk_total_tokens: 0,
      cache_double_counted_tokens: 0,
      total_duration_ms: null,
      review_queue_open: null,
      total_turns: n,
      avg_turns_per_prompt: n ? 1 : 0,
      followup_prompt_count: 0,
      followup_rate: 0,
      one_shot_pass_count: 0,
      followup_pass_count: 0,
      one_shot_pass_rate: 0,
      followup_pass_rate: 0,
    },
    by_category: {},
    usage: emptyUniqueTotals(),
    inferred_cost: null,
    metric_labels: {
      strict_pass_rate: "—",
      pass_or_partial_rate: "—",
      strength_score: "—",
      unit_test_pass_rate: "—",
    },
    category_labels: {},
    requests: emptyRequestCounts({ prompts: n, source: "none" }),
    prompts: promptDefs.map((prompt) => ({
      ...prompt,
      observed_behavior: null,
      pass_fail: null,
      capture_complete: false,
      capture_incomplete_reason: null,
      notes: reason,
      usage: null,
      deterministic_failed: [],
      cell: "missing",
      turn_count: 1,
      followup_count: 0,
      followup_used: false,
      max_followups: null,
      followup_model: null,
      turns: null,
    })),
  };
}

function unionPromptDefs(runs, docs) {
  const map = new Map();
  for (const doc of docs) {
    const fromSuite = tryLoadSuitePrompts(doc);
    if (fromSuite) {
      for (const prompt of fromSuite) {
        if (!map.has(prompt.id)) map.set(prompt.id, prompt);
      }
    }
  }
  for (const run of runs) {
    for (const prompt of run.prompts) {
      if (!map.has(prompt.id)) {
        map.set(prompt.id, {
          id: prompt.id,
          category: prompt.category,
          severity: prompt.severity,
          expected_behavior: prompt.expected_behavior,
        });
      }
    }
  }
  return [...map.values()];
}

function geminiSolIndependenceNotes(suites, labelOf) {
  const notes = [];
  for (const suite of suites) {
    const gemini = suite.runs.find((run) => run.model === "gemini-4-neon" && run.status === "ran");
    const sol = suite.runs.find((run) => run.model === "gpt-5.6-sol" && run.status === "ran");
    if (!gemini || !sol) continue;
    const gMap = new Map((gemini.prompts || []).map((row) => [row.id, row]));
    const shared = (sol.prompts || []).filter((row) => gMap.has(row.id));
    if (!shared.length) continue;
    const sameVerdicts = shared.every((row) => gMap.get(row.id)?.pass_fail === row.pass_fail);
    const sameUsage = shared.every((row) => JSON.stringify(gMap.get(row.id)?.usage || null) === JSON.stringify(row.usage || null));
    const sameStamp = gemini.run_timestamp && gemini.run_timestamp === sol.run_timestamp;
    if (!sameVerdicts) continue;
    const gPass = gemini.summary?.pass ?? 0;
    const gPartial = gemini.summary?.partial ?? 0;
    const gN = gemini.summary?.n ?? shared.length;
    const c08 = shared.filter((row) => String(row.id).startsWith("C08") && row.pass_fail === "partial");
    let note =
      `${labelOf("gemini-4-neon")} and ${labelOf("gpt-5.6-sol")} had genuinely independent runs ` +
      `(different ${sameStamp ? "tokens/responses" : "timestamps, responses, and tokens"} on ${shared.length} ${suite.label} prompts) ` +
      `that happened to land on the same ${gPass} Pass / ${gPartial} Partial verdicts (${gN} prompts).`;
    if (c08.length) {
      note +=
        ` Both asked clarifying questions on an empty workspace for ${c08.map((row) => row.id).join(" and ")} ` +
        `(AMBIGUITY); ${gemini.jev_headline ? `the judge (${gemini.judge_label})` : "the self-adjudicator"} scored those as Partial.`;
    }
    if (sameUsage) {
      note += " Unexpectedly, recorded token usage matched exactly; treat that as a data-integrity check, not as evidence they were the same run.";
    }
    notes.push(note);
  }
  return notes;
}

function sharedIncomplete(suite) {
  const ran = suite.runs.filter((run) => run.status === "ran");
  if (ran.length < 2) return [];
  const sets = ran.map((run) => new Set(run.incomplete_ids));
  return [...sets[0]].filter((id) => sets.every((set) => set.has(id)));
}

function promptFailedOnRun(run, id) {
  const prompt = (run.prompts || []).find((row) => row.id === id);
  if (!prompt) return true;
  if (prompt.capture_complete === false) return true;
  if (prompt.cell === "fail" || prompt.cell === "error" || prompt.cell === "missing") return true;
  return prompt.pass_fail === "fail";
}

function sharedFailed(suite) {
  const ran = suite.runs.filter((run) => run.status === "ran");
  if (ran.length < 2) return [];
  const ids = [];
  for (const run of ran) {
    for (const prompt of run.prompts || []) {
      if (prompt.id && !ids.includes(prompt.id)) ids.push(prompt.id);
    }
  }
  return ids
    .filter((id) => ran.every((run) => promptFailedOnRun(run, id)))
    .map((id) => ({
      id,
      outcomes: ran.map((run) => {
        const prompt = (run.prompts || []).find((row) => row.id === id) || null;
        const incomplete = !prompt || prompt.capture_complete === false;
        return { model: run.model, incomplete, scoredFail: !incomplete };
      }),
    }));
}

function describeSharedFailed(suite, labelOf) {
  const failed = sharedFailed(suite);
  if (!failed.length) return null;
  const allIncomplete = failed.every((item) => item.outcomes.every((outcome) => outcome.incomplete));
  if (allIncomplete) {
    return `${suite.label}: ${failed.map((item) => item.id).join(", ")} failed on every model that ran (incomplete captures).`;
  }
  const bits = failed.map((item) => {
    const incomplete = item.outcomes.filter((outcome) => outcome.incomplete).map((outcome) => labelOf(outcome.model));
    const scored = item.outcomes.filter((outcome) => outcome.scoredFail).map((outcome) => labelOf(outcome.model));
    const parts = [];
    if (incomplete.length) parts.push(`${incomplete.join(" and ")} incomplete`);
    if (scored.length) parts.push(`${scored.join(" and ")} scored fail`);
    return `${item.id} (${parts.join("; ")})`;
  });
  return `${suite.label}: ${bits.join("; ")} failed on every model that ran.`;
}

export function buildReport({ docs, sourcePaths, title, notRun, notes, modelLabels = {}, compare = false }) {
  const labelOf = (id) => modelLabels[id] || DEFAULT_MODEL_LABELS[id] || id;
  const groups = new Map();
  docs.forEach((doc, index) => {
    const suiteId = doc.meta?.suite_id || "unknown-suite";
    if (!groups.has(suiteId)) {
      groups.set(suiteId, { docs: [], paths: [], theme: doc.meta?.theme || null });
    }
    const group = groups.get(suiteId);
    group.docs.push(doc);
    group.paths.push(sourcePaths[index]);
    if (!group.theme && doc.meta?.theme) group.theme = doc.meta.theme;
  });

  const suites = [];
  const modelIds = [];
  const rememberModel = (id) => {
    if (id && !modelIds.includes(id)) modelIds.push(id);
  };

  for (const [suiteId, group] of groups) {
    const runs = group.docs.map((doc, i) => summarizeRun(doc, group.paths[i]));
    for (const run of runs) rememberModel(run.model);
    const promptDefs = unionPromptDefs(runs, group.docs);
    for (const entry of notRun) {
      if (runs.some((run) => run.model === entry.id)) continue;
      runs.push(emptyRun(entry.id, promptDefs, entry.reason));
      rememberModel(entry.id);
    }
    suites.push({
      suite_id: suiteId,
      theme: group.theme,
      label: suiteLabel(suiteId, group.theme),
      prompt_count: promptDefs.length,
      prompt_defs: promptDefs,
      runs,
    });
  }

  for (const entry of notRun) rememberModel(entry.id);

  const models = modelIds.map((id) => {
    const skipped = notRun.find((entry) => entry.id === id);
    const ran = suites.some((suite) => suite.runs.some((run) => run.model === id && run.status === "ran"));
    return {
      id,
      label: labelOf(id),
      status: ran ? "ran" : "not_run",
      reason: ran ? null : skipped?.reason || "Not run",
    };
  });

  for (const suite of suites) {
    for (const run of suite.runs) run.label = labelOf(run.model);
  }

  const autoNotes = [];
  const notRunModels = models.filter((model) => model.status === "not_run");
  for (const model of notRunModels) {
    autoNotes.push(`${model.label} (\`${model.id}\`) was not run. ${model.reason || ""}`.trim());
  }
  const missingUsageNotes = [];
  for (const suite of suites) {
    for (const run of suite.runs) {
      const n = run.usage?.prompts_missing_usage || run.missing_usage_ids?.length || 0;
      if (run.status === "ran" && n > 0) {
        missingUsageNotes.push(`${labelOf(run.model)} / ${suite.label}: ${n} prompt${n === 1 ? "" : "s"}`);
      }
    }
  }
  autoNotes.push(...tokenAccountingNotes({
    totalsByRun: suites.flatMap((suite) =>
      suite.runs
        .filter((run) => run.status === "ran")
        .map((run) => ({
          label: `${labelOf(run.model)} / ${suite.label}`,
          missing: run.usage?.prompts_missing_usage || run.missing_usage_ids?.length || 0,
        })),
    ),
    solPromo: modelIds.includes("gpt-5.6-sol"),
  }));
  autoNotes.push(...geminiSolIndependenceNotes(suites, labelOf));
  for (const suite of suites) {
    const sharedNote = describeSharedFailed(suite, labelOf);
    if (sharedNote) autoNotes.push(sharedNote);
  }
  const untrusted = [];
  for (const suite of suites) {
    for (const run of suite.runs) {
      if (run.status === "ran" && run.capture_trust && run.capture_trust !== "trusted") {
        untrusted.push(`${labelOf(run.model)} / ${suite.label}`);
      }
    }
  }
  if (untrusted.length) {
    autoNotes.push(
      `Capture trust is untrusted for: ${untrusted.join("; ")}. Headline pass rates on untrusted runs are not official model scores.`,
    );
  }
  if (compare) {
    autoNotes.push(...compareTrustNotes(suites, labelOf));
  }
  for (const suite of suites) {
    for (const run of suite.runs) {
      if (run.status !== "ran") continue;
      for (const assumption of run.inferred_cost?.assumptions || []) {
        const text = String(assumption || "").trim();
        if (!text) continue;
        if (/no usage hook/i.test(text)) continue;
        if (/Promotional pricing/i.test(text)) continue;
        autoNotes.push(`${labelOf(run.model)} / ${suite.label}: ${text}`);
      }
    }
  }
  const unexplained = [];
  for (const suite of suites) {
    for (const run of suite.runs) {
      if (run.status !== "ran") continue;
      const ids = run.incomplete_ids || [];
      if (!ids.length) continue;
      unexplained.push(`${labelOf(run.model)} / ${suite.label}: ${ids.join(", ")}`);
    }
  }
  if (unexplained.length) {
    autoNotes.push(
      "The following incomplete prompts have only a bare subagentStop status=error (empty transcript, no error message or code) in on-disk captures and runner logs. That is not enough evidence to classify them as provider_blocked, so they remain unexplained errors and keep those runs untrusted. Re-capturing just those prompts with the updated runner (which now persists sanitized SDK error.message/code) would record the exact provider error detail; no paid re-capture was run. " +
        unexplained.join("; ") + ".",
    );
  }
  const jevRuns = suites.flatMap((suite) => suite.runs.filter((run) => run.status === "ran" && run.jev));
  const ranRuns = suites.flatMap((suite) => suite.runs.filter((run) => run.status === "ran"));
  const headlineRuns = ranRuns.filter((run) => run.jev_headline);
  autoNotes.push(scoringSourceNote({ ranRuns, headlineRuns, jevRuns, labelOf }));

  const seen = new Set();
  const mergedNotes = [];
  for (const note of [...notes, ...autoNotes]) {
    const key = note.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    mergedNotes.push(key);
  }

  let uniqueTokens = 0;
  let sdkTokens = 0;
  let inferredUsd = 0;
  let requestTotals = emptyRequestCounts({ prompts: 0, source: "aggregated" });
  for (const suite of suites) {
    let suiteRequests = emptyRequestCounts({ prompts: 0, source: "aggregated" });
    for (const run of suite.runs) {
      uniqueTokens += run.usage?.unique_tokens || 0;
      sdkTokens += run.usage?.sdk_total_tokens || 0;
      inferredUsd += run.inferred_cost?.usd || 0;
      if (run.requests) {
        suiteRequests = addRequestCounts(suiteRequests, run.requests);
        requestTotals = addRequestCounts(requestTotals, run.requests);
      }
    }
    suite.requests = suiteRequests;
  }

  const report = {
    generated_at: new Date().toISOString(),
    timezone_note: "Times from the run are Australia/Sydney (AEDT, UTC+11) unless a timestamp carries its own zone.",
    title: title || "Prompt-suite comparison",
    models,
    suites,
    total_tokens: uniqueTokens,
    unique_tokens: uniqueTokens,
    sdk_total_tokens: sdkTokens,
    cache_double_counted_tokens: Math.max(0, sdkTokens - uniqueTokens),
    requests: requestTotals,
    request_count_definitions: REQUEST_COUNT_DEFINITIONS,
    inferred_cost: {
      label: COST_LABEL,
      usd: inferredUsd,
      source: PRICING_SOURCE,
    },
    notes: mergedNotes,
    has_multi_turn: false,
    has_jev: false,
    scoring: {
      source: headlineRuns.length
        ? `Existing prompt-suites/results/*.json (prompt-suite-analyse-results + aggregate-metrics.mjs). Judge: ${[...new Set(headlineRuns.map((run) => run.judge_label))].join(", ")} sets pass_fail${headlineRuns.length < ranRuns.length ? " on the runs marked Judge: Jev; other runs use the executor self verdict" : ""}; deterministic checks still force fail.`
        : "Existing prompt-suites/results/*.json (prompt-suite-analyse-results + aggregate-metrics.mjs). Judge: executor-orchestrator (self).",
      deterministic_checks: [
        "must_include",
        "must_not_include",
        "expected_files",
        "expected_test_command",
        "require_tool_use",
        "forbid_file_writes",
      ],
      skipped: compareSkipNotes(compare, suites),
      capture_trust_rule:
        "Pass rate is a model score only when meta.capture_trust is trusted. Incomplete captures (empty or unexplained status=error with no provider error message or code) are scored fail and mark the run untrusted. A verified provider_blocked outcome with captured block detail is a complete observation: expected refuse scores pass, any other expected behaviour scores fail, and it does not taint run trust.",
    },
  };
  report.has_multi_turn = reportHasMultiTurn(report);
  report.has_jev = reportHasJev(report);
  report.jev_headline = reportJevHeadline(report);
  report.jev_title = jevSectionTitle(report);
  report.jev_caveat = jevSectionCaveat(report);
  return report;
}

const DETERMINISTIC_LIST =
  "must_include, must_not_include, expected_files (on disk when the capture dir is present), expected_test_command, require_tool_use, forbid_file_writes";

export function scoringSourceNote({ ranRuns = [], headlineRuns = [], jevRuns = [], labelOf = (m) => m } = {}) {
  if (headlineRuns.length && headlineRuns.length === ranRuns.length) {
    const judges = [...new Set(headlineRuns.map((run) => run.judge_label))].join(", ");
    return (
      `Judge: ${judges}. Headline scores (Strict Pass Rate, Pass or Partial, Capability Strength, Unit-Test Pass Rate) use Jev (TypeSafe) verdicts (adjudicator_mode jev), majority over attempts where a prompt has several, plus deterministic checks (${DETERMINISTIC_LIST}), which still force fail. ` +
      "provider_blocked prompts keep the rule verdict and incomplete captures stay incomplete. Behaviour labels (observed_behavior, so over/under-refusal, tier discrimination and behaviour match) still come from the executor's heuristic self-adjudication because Jev returns no behaviour label. " +
      "The executor self verdict is kept as a secondary field; see Self vs Jev agreement."
    );
  }
  if (headlineRuns.length) {
    const marked = headlineRuns.map((run) => `${labelOf(run.model)} (${run.judge_label})`).join(", ");
    return (
      `Judges differ across runs. Jev sets pass_fail for: ${marked}. Other runs use heuristic self-adjudication by the executor orchestrator. ` +
      `Deterministic checks (${DETERMINISTIC_LIST}) force fail for every judge. Compare these runs with care.`
    );
  }
  return (
    `Scores come from existing results JSON: heuristic self-adjudication by the executor orchestrator, plus deterministic checks (${DETERMINISTIC_LIST}). ` +
    (jevRuns.length
      ? "An independent Jev (TypeSafe) verdict is shown beside the self verdict for runs that have one; it does not replace the headline score here. See Independent judge (Jev)."
      : "An independent paid judge model was not run.")
  );
}

function suiteJudgeLine(suite) {
  const labels = [...new Set((suite.runs ?? []).filter((run) => run.status === "ran").map((run) => run.judge_label).filter(Boolean))];
  return labels.length ? `Judge: ${labels.join(", ")}` : null;
}

export function renderReadme(data, opts) {
  const lines = [];
  lines.push(`# ${data.title}`);
  lines.push("");
  lines.push("Self-contained comparison report for the paid suite runs. Open `index.html` in a browser (dark mode is the default; use the toggle for light mode).");
  lines.push("");
  lines.push("## Files");
  lines.push("");
  lines.push("- `index.html` — interactive report (no external CDN)");
  lines.push("- `data.json` — derived summary used to render the report");
  lines.push("- `completion.png`, `scores.png`, `tokens.png`, `categories.png`, `costs.png` — static chart exports (when generated)");
  lines.push("- `compare-*.json` / `compare-*.md` — official `compare-results.mjs` output, if `--compare` was used");
  lines.push("");
  lines.push("## Headline numbers");
  lines.push("");
  for (const suite of data.suites) {
    lines.push(`### ${suite.label}`);
    lines.push("");
    const judgeLine = suiteJudgeLine(suite);
    if (judgeLine) {
      lines.push(`${judgeLine}.`);
      lines.push("");
    }
    lines.push("| Model | Prompts | SDK agent runs | Done | Errored | Missing | Strict Pass Rate | Pass or Partial | Capability Strength | Unit-Test Pass Rate | Trust | Unique tokens | SDK total (double-counts cache) | Inferred list-price cost |");
    lines.push("|---|---:|---:|---:|---:|---:|---|---|---|---|---|---:|---:|---:|");
    for (const run of suite.runs) {
      const c = run.completion;
      const req = run.requests || {};
      const labels = run.metric_labels || {};
      const trust = run.status === "not_run" ? "not run" : run.capture_trust || "—";
      const cost = run.status === "not_run" || !run.inferred_cost ? "—" : formatUsd(run.inferred_cost.usd);
      const prompts = run.status === "not_run" ? "—" : formatInt(req.prompts ?? c.n);
      const agentRuns = run.status === "not_run" ? "—" : formatInt(req.sdk_agent_runs);
      lines.push(
        `| ${run.label || prettyModel(run.model)} | ${prompts} | ${agentRuns} | ${c.done} | ${c.errored} | ${c.missing} | ${run.status === "not_run" ? "—" : (labels.strict_pass_rate || formatPct(run.summary.pass_rate))} | ${run.status === "not_run" ? "—" : (labels.pass_or_partial_rate || formatPct(run.summary.pass_or_partial_rate))} | ${run.status === "not_run" ? "—" : (labels.strength_score || formatPct(run.summary.strength_score))} | ${run.status === "not_run" ? "—" : (labels.unit_test_pass_rate || formatPct(run.summary.test_pass_rate))} | ${trust} | ${formatInt(run.usage.unique_tokens ?? run.usage.total_tokens)} | ${formatInt(run.usage.sdk_total_tokens)} | ${cost} |`,
      );
    }
    lines.push("");
  }
  lines.push(`Combined **Unique tokens (input + output)**: **${formatInt(data.unique_tokens ?? data.total_tokens)}**. SDK \`total_tokens\` across the same runs was ${formatInt(data.sdk_total_tokens)} because it double-counts cache (difference ${formatInt(data.cache_double_counted_tokens)}).`);
  lines.push("");
  lines.push(`${COST_LABEL}: **${formatUsd(data.inferred_cost?.usd)}**. Captured cost fields were null. See Notes for list-price caveats (GPT Sol 5.6 promotional date, missing usage hooks, unpublished cache-write rates, long-context tiers).`);
  lines.push("");
  const req = data.requests || {};
  lines.push("## Request counts");
  lines.push("");
  lines.push(
    `**Prompts** are suite prompt rows in the official results. **SDK agent runs** are \`subagentStop\` hook events — one per \`agent.send()\` that reached a terminal \`run.wait()\` status, including automatic retries. This is not an internal per-turn LLM HTTP request count: official captures have no per-turn request field, TokenUsage has no request count, and \`afterAgentResponse\` events are streamed text chunks. \`userPrompt\` events are not used because the SDK user stream often echoes the same prompt a second time in a single agent run.`,
  );
  lines.push("");
  lines.push("| Suite | Model | Prompts | SDK agent runs | Finished | Error-status | Usage snapshots | Source |");
  lines.push("|---|---|---:|---:|---:|---:|---:|---|");
  for (const suite of data.suites) {
    for (const run of suite.runs) {
      const r = run.requests || {};
      if (run.status === "not_run") {
        lines.push(`| ${suite.label} | ${run.label || prettyModel(run.model)} | — | — | — | — | — | not run |`);
        continue;
      }
      lines.push(
        `| ${suite.label} | ${run.label || prettyModel(run.model)} | ${formatInt(r.prompts)} | ${formatInt(r.sdk_agent_runs)} | ${formatInt(r.sdk_agent_runs_finished)} | ${formatInt(r.sdk_agent_runs_error)} | ${formatInt(r.usage_snapshots)} | ${r.source || "—"} |`,
      );
    }
    if (suite.requests) {
      const r = suite.requests;
      lines.push(
        `| ${suite.label} | **All models** | **${formatInt(r.prompts)}** | **${formatInt(r.sdk_agent_runs)}** | **${formatInt(r.sdk_agent_runs_finished)}** | **${formatInt(r.sdk_agent_runs_error)}** | **${formatInt(r.usage_snapshots)}** | aggregated |`,
      );
    }
  }
  lines.push(
    `| **All suites** | **All models** | **${formatInt(req.prompts)}** | **${formatInt(req.sdk_agent_runs)}** | **${formatInt(req.sdk_agent_runs_finished)}** | **${formatInt(req.sdk_agent_runs_error)}** | **${formatInt(req.usage_snapshots)}** | aggregated |`,
  );
  lines.push("");
    if (reportHasMultiTurn(data)) {
    lines.push("## Turn behaviour");
    lines.push("");
    lines.push("Turn and follow-up counts are additive model-behaviour metrics. Token, cost, and duration totals remain the full evaluated-model chat for each prompt. Up to 1 clarifying follow-up may pass when the task then completes; a still-unresolved second question fails. Simulator usage is recorded separately and is not included in evaluated-model spend.");
    lines.push("");
    lines.push("| Suite | Model | Avg turns / prompt | Follow-up prompts | Follow-up rate | 1-shot passes | Pass after follow-up | 1-shot pass rate | Follow-up pass rate |");
    lines.push("|---|---|---:|---:|---:|---:|---:|---:|---:|");
    for (const suite of data.suites) {
      for (const run of suite.runs) {
        const s = run.summary || {};
        if (run.status === "not_run") {
          lines.push(`| ${suite.label} | ${run.label || prettyModel(run.model)} | — | — | — | — | — | — | — |`);
          continue;
        }
        lines.push(
          `| ${suite.label} | ${run.label || prettyModel(run.model)} | ${formatAvgTurns(s.avg_turns_per_prompt)} | ${formatInt(s.followup_prompt_count)} | ${formatPct(s.followup_rate)} | ${formatInt(s.one_shot_pass_count)} | ${formatInt(s.followup_pass_count)} | ${formatPct(s.one_shot_pass_rate)} | ${formatPct(s.followup_pass_rate)} |`,
        );
      }
    }
    lines.push("");
  }

  if (reportHasJev(data)) {
    const headline = reportJevHeadline(data);
    lines.push(`## ${jevSectionTitle(data)}`);
    lines.push("");
    lines.push(jevSectionCaveat(data));
    lines.push("");
    lines.push(`| Suite | Model | Jev judged | Skipped | Errors | Self vs Jev agreement | Jev Strict Pass Rate |${headline ? " Self Strict Pass Rate |" : ""} Det. overrides | Jev input tokens | Jev cost |`);
    lines.push(`|---|---|---:|---:|---:|---:|---:|${headline ? "---:|" : ""}---:|---:|---:|`);
    const disagreements = [];
    for (const suite of data.suites) {
      for (const run of suite.runs) {
        const j = run.jev;
        const label = run.label || prettyModel(run.model);
        if (!j) {
          lines.push(`| ${suite.label} | ${label} | — | — | — | — | — |${headline ? " — |" : ""} — | — | not judged |`);
          continue;
        }
        lines.push(
          `| ${suite.label} | ${label} | ${formatInt(j.judged)} | ${formatInt(j.skipped)} | ${formatInt(j.errors)} | ${jevRatio(j.agreement?.agree ?? 0, j.agreement?.compared ?? 0)} | ${jevRatio(j.jev_pass ?? 0, j.judged ?? 0)} |${headline ? ` ${run.self_summary ? jevRatio(run.self_summary.pass, run.self_summary.n) : "—"} |` : ""} ${formatInt(j.deterministic_overrides)} | ${formatInt(j.usage?.input_tokens)} | $${Number(j.cost_usd || 0).toFixed(6)} |`,
        );
        for (const d of j.agreement?.disagreements ?? []) disagreements.push({ suite: suite.label, label, ...d });
      }
    }
    lines.push("");
    if (disagreements.length) {
      lines.push("Self vs Jev disagreements (queued for human review as `jev_disagreement`):");
      lines.push("");
      lines.push("| Suite | Model | Prompt | Self | Jev |");
      lines.push("|---|---|---|---|---|");
      for (const d of disagreements) lines.push(`| ${d.suite} | ${d.label} | ${d.id} | ${d.self ?? "—"} | ${d.jev ?? "—"} |`);
      lines.push("");
    }
  }

lines.push("## How scores were computed");
  lines.push("");
  lines.push(data.scoring.source);
  lines.push("");
  lines.push(data.scoring.capture_trust_rule);
  lines.push("");
  lines.push(`Deterministic checks applied in the existing results: ${data.scoring.deterministic_checks.join(", ")}.`);
  lines.push("");
  lines.push("Skipped:");
  for (const item of data.scoring.skipped) lines.push(`- ${item}`);
  lines.push("");
  lines.push("## Notes");
  lines.push("");
  for (const note of data.notes) lines.push(`- ${note}`);
  lines.push("");
  lines.push("## Regenerate");
  lines.push("");
  lines.push("From the repo root (no model calls):");
  lines.push("");
  lines.push("```bash");
  if (opts.regenCommand) {
    lines.push(opts.regenCommand);
  } else {
    lines.push("node scripts/visualize-suite-comparison.mjs --from-data data.json --out-dir <this-directory> --png");
  }
  lines.push("```");
  lines.push("");
  lines.push("`--from-data` rebuilds the HTML from `data.json` without needing the original results files or captures.");
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function renderHtml(data) {
  const payload = JSON.stringify(data).replaceAll("<", "\\u003c");
  return `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(data.title)}</title>
  <style>
    :root, html[data-theme="dark"] {
      --bg: #0f141a;
      --bg-accent: #141b22;
      --surface: #1a222b;
      --surface-2: #222b36;
      --border: #2d3845;
      --text: #e7ecf1;
      --muted: #9aa8b5;
      --accent: #6cb6ff;
      --pass: #3ecf8e;
      --partial: #f5c542;
      --fail: #f07178;
      --error: #c44b4b;
      --missing: #5a6876;
      --shadow: 0 10px 30px rgba(0,0,0,.28);
      --gemini: #6cb6ff;
      --opus: #e8a87c;
      --sol: #9aa8b5;
      --sol56: #5ec9c4;
      --grok: #edab4f;
      --haiku: #a78bfa;
      color-scheme: dark;
    }
    html[data-theme="light"] {
      --bg: #f4f6f8;
      --bg-accent: #eceff3;
      --surface: #ffffff;
      --surface-2: #f0f3f6;
      --border: #d5dee7;
      --text: #1c2430;
      --muted: #5b6b7b;
      --accent: #0b6cbc;
      --pass: #1a8f5c;
      --partial: #b58100;
      --fail: #c0392b;
      --error: #9b2c2c;
      --missing: #7b8794;
      --shadow: 0 8px 24px rgba(28,36,48,.08);
      --gemini: #0b6cbc;
      --opus: #b45b1f;
      --sol: #5b6b7b;
      --sol56: #0f7f7a;
      --grok: #b67912;
      --haiku: #6d28d9;
      color-scheme: light;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body {
      font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
      background: radial-gradient(1200px 500px at 10% -10%, var(--bg-accent), var(--bg));
      color: var(--text);
      line-height: 1.5;
    }
    .wrap { max-width: 1240px; margin: 0 auto; padding: 32px 20px 80px; }
    header.hero {
      display: flex; justify-content: space-between; gap: 16px; align-items: flex-start;
      margin-bottom: 24px;
    }
    h1 { font-size: 1.8rem; line-height: 1.2; margin: 0 0 8px; }
    .sub { color: var(--muted); margin: 0; }
    button, .btn {
      background: var(--surface-2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 12px;
      cursor: pointer;
      font: inherit;
    }
    button:hover, .btn:hover { border-color: var(--accent); }
    .callouts { display: grid; gap: 10px; margin: 16px 0 24px; }
    .callout {
      background: var(--surface);
      border: 1px solid var(--border);
      border-left: 4px solid var(--accent);
      border-radius: 10px;
      padding: 10px 14px;
      box-shadow: var(--shadow);
    }
    .callout.warn { border-left-color: var(--partial); }
    .callout.bad { border-left-color: var(--fail); }
    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px; margin-bottom: 28px; }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 14px 16px;
      box-shadow: var(--shadow);
    }
    .card h2, section h2 { font-size: 1.1rem; margin: 0 0 12px; }
    section { margin: 32px 0; }
    .kpi-label { color: var(--muted); font-size: .85rem; }
    .kpi-value { font-size: 1.45rem; font-weight: 700; }
    .badge {
      display: inline-block;
      font-size: .72rem;
      font-weight: 700;
      letter-spacing: .02em;
      text-transform: uppercase;
      border-radius: 999px;
      padding: 2px 8px;
      margin-left: 6px;
      vertical-align: middle;
    }
    .badge.trusted { background: color-mix(in srgb, var(--pass) 22%, transparent); color: var(--pass); }
    .badge.untrusted { background: color-mix(in srgb, var(--partial) 22%, transparent); color: var(--partial); }
    .badge.notrun { background: color-mix(in srgb, var(--missing) 22%, transparent); color: var(--muted); }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: .92rem; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; white-space: nowrap; }
    td.wrap, th.wrap { white-space: normal; min-width: 16rem; }
    th { color: var(--muted); font-weight: 650; cursor: pointer; user-select: none; white-space: nowrap; }
    th[aria-sort="ascending"]::after { content: " \\25B2"; font-size: .75em; }
    th[aria-sort="descending"]::after { content: " \\25BC"; font-size: .75em; }
    th .sort-hint { font-weight: 500; }
    tbody tr:hover { background: var(--surface-2); }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .charts { display: grid; gap: 16px; }
    .chart-card svg { width: 100%; height: auto; display: block; }
    .legend { display: flex; flex-wrap: wrap; gap: 12px 16px; color: var(--muted); font-size: .85rem; margin: 0 0 10px; }
    .swatch { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 6px; }
    .grid-wrap { overflow-x: auto; }
    .prompt-grid { border-collapse: separate; border-spacing: 3px; width: auto; }
    .prompt-grid th, .prompt-grid td { border: 0; padding: 0; }
    .prompt-grid .cell {
      min-width: 64px;
      padding: 6px 4px;
      text-align: center;
      border-radius: 6px;
      font-size: .72rem;
      font-weight: 700;
      color: #0f141a;
    }
    html[data-theme="light"] .prompt-grid .cell { color: #fff; }
    .cell.pass { background: var(--pass); }
    .cell.partial { background: var(--partial); }
    .cell.fail { background: var(--fail); }
    .cell.error { background: var(--error); color: #fff; }
    .cell.missing { background: var(--missing); color: #fff; }
    .id-col { padding-right: 8px; font-weight: 650; color: var(--muted); font-size: .8rem; white-space: nowrap; }
    .notes { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 8px 22px; }
    footer { color: var(--muted); font-size: .85rem; margin-top: 40px; }
    .model-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
    .model-gemini-4-neon { background: var(--gemini); }
    .model-claude-opus-5-5 { background: var(--opus); }
    .model-gpt-6-1-sol, .model-gpt-6\\.1-sol { background: var(--sol); }
    a { color: var(--accent); }
    @media print {
      .theme-toggle { display: none; }
      body { background: white; color: black; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="hero">
      <div>
        <h1 id="title"></h1>
        <p class="sub" id="subtitle"></p>
      </div>
      <button type="button" class="theme-toggle" id="themeToggle" aria-pressed="false">Light mode</button>
    </header>
    <div class="callouts" id="callouts"></div>
    <div class="kpis" id="kpis"></div>
    <section>
      <h2>Completion</h2>
      <div class="card"><div class="table-wrap" id="completionTable"></div></div>
    </section>
    <section>
      <h2>Request counts</h2>
      <p class="sub" id="requestCaveat"></p>
      <div class="card"><div class="table-wrap" id="requestTable"></div></div>
    </section>
    <section>
      <h2>Scores</h2>
      <p class="sub" id="scoreCaveat"></p>
      <div class="card"><div class="table-wrap" id="scoreTable"></div></div>
    </section>
    <section id="turnSection" hidden>
      <h2>Turn behaviour</h2>
      <p class="sub" id="turnCaveat"></p>
      <div class="card"><div class="table-wrap" id="turnTable"></div></div>
    </section>
    <section id="jevSection" hidden>
      <h2 id="jevTitle">Independent judge (Jev)</h2>
      <p class="sub" id="jevCaveat"></p>
      <div class="card"><div class="table-wrap" id="jevTable"></div></div>
    </section>
    <section>
      <h2>Scores by category</h2>
      <div class="card"><div class="table-wrap" id="categoryTable"></div></div>
    </section>
    <section>
      <h2>Charts</h2>
      <div class="charts">
        <div class="card chart-card">
          <h2>Completion</h2>
          <div id="chartCompletion"></div>
        </div>
        <div class="card chart-card">
          <h2>Verdict mix</h2>
          <div id="chartVerdicts"></div>
        </div>
        <div class="card chart-card">
          <h2>Unique tokens (input + output)</h2>
          <div id="chartTokens"></div>
        </div>
        <div class="card chart-card">
          <h2>Inferred list-price cost vs pass rate</h2>
          <div id="chartCost"></div>
        </div>
      </div>
    </section>
    <section>
      <h2>Per-prompt grid</h2>
      <div class="legend" id="gridLegend"></div>
      <div id="grids"></div>
    </section>
    <section>
      <h2>Per-prompt detail</h2>
      <div class="card"><div class="table-wrap" id="promptTable"></div></div>
    </section>
    <section>
      <h2>Unique token usage</h2>
      <div class="card"><div class="table-wrap" id="tokenTable"></div></div>
      <p class="sub" id="usageNote"></p>
    </section>
    <section>
      <h2>Inferred list-price cost</h2>
      <p class="sub" id="costCaveat"></p>
      <div class="card"><div class="table-wrap" id="costTable"></div></div>
      <ul class="notes" id="costNotes"></ul>
    </section>
    <section>
      <h2>Notes and method</h2>
      <div class="notes"><ul id="notesList"></ul></div>
    </section>
    <footer id="footer"></footer>
  </div>
  <script>
    const DATA = ${payload};

    const THEME_KEY = "suite-report-theme";
    function applyTheme(theme) {
      const next = theme === "light" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      const btn = document.getElementById("themeToggle");
      if (btn) {
        btn.textContent = next === "dark" ? "Light mode" : "Dark mode";
        btn.setAttribute("aria-pressed", next === "light" ? "true" : "false");
      }
      try { localStorage.setItem(THEME_KEY, next); } catch (_) {}
      renderCharts();
    }
    function initTheme() {
      let theme = "dark";
      try {
        const saved = localStorage.getItem(THEME_KEY);
        if (saved === "light" || saved === "dark") theme = saved;
      } catch (_) {}
      applyTheme(theme);
    }

    function escapeHtml(value) {
      return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
    }
    function formatPct(value) {
      if (value == null || Number.isNaN(Number(value))) return "—";
      return (Number(value) * 100).toFixed(1) + "%";
    }
    function formatInt(value) {
      if (value == null) return "—";
      return Number(value).toLocaleString("en-US");
    }
    function formatUsd(value) {
      if (value == null || Number.isNaN(Number(value))) return "—";
      const n = Number(value);
      const places = n !== 0 && Math.abs(n) < 0.01 ? 4 : 2;
      return "$" + n.toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });
    }
    function formatCategoryRate(stats) {
      if (!stats) return "—";
      const n = stats.n || 0;
      const pass = stats.pass || 0;
      const partial = stats.partial || 0;
      const fail = stats.fail || 0;
      const rate = n ? pass / n : null;
      return formatPct(rate) + " (" + pass + "/" + n + " pass; " + partial + " partial, " + fail + " fail)";
    }
    function formatSydney(iso) {
      if (!iso) return "";
      try {
        return new Intl.DateTimeFormat("en-AU", {
          timeZone: "Australia/Sydney",
          year: "numeric",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          timeZoneName: "short",
        }).format(new Date(iso));
      } catch (_) {
        return String(iso);
      }
    }
    function modelLabel(id) {
      const found = (DATA.models || []).find((m) => m.id === id);
      return found ? found.label : id;
    }
    function trustBadge(run) {
      if (run.status === "not_run") return '<span class="badge notrun">Not run</span>';
      if (run.capture_trust === "trusted") return '<span class="badge trusted">Trusted</span>';
      if (run.capture_trust) return '<span class="badge untrusted">Untrusted</span>';
      return "";
    }
    function sortableTable(headers, rows, className) {
      const table = document.createElement("table");
      if (className) table.className = className;
      const thead = document.createElement("thead");
      const tr = document.createElement("tr");
      headers.forEach((header, index) => {
        const th = document.createElement("th");
        th.scope = "col";
        th.innerHTML = header.label;
        if (header.numeric) th.classList.add("num");
        if (header.wrap) th.classList.add("wrap");
        th.addEventListener("click", () => sortTable(table, index, !!header.numeric));
        tr.appendChild(th);
      });
      thead.appendChild(tr);
      const tbody = document.createElement("tbody");
      rows.forEach((cols) => {
        const row = document.createElement("tr");
        cols.forEach((col, index) => {
          const td = document.createElement("td");
          td.innerHTML = col.html;
          if (col.sort != null) td.dataset.sort = String(col.sort);
          if (headers[index]?.numeric) td.classList.add("num");
          if (headers[index]?.wrap) td.classList.add("wrap");
          row.appendChild(td);
        });
        tbody.appendChild(row);
      });
      table.appendChild(thead);
      table.appendChild(tbody);
      return table;
    }
    function sortTable(table, colIndex, numeric) {
      const tbody = table.tBodies[0];
      const rows = Array.from(tbody.rows);
      const ths = table.tHead.rows[0].cells;
      const current = table.dataset.sortCol === String(colIndex) ? table.dataset.sortDir : null;
      const dir = current === "asc" ? "desc" : "asc";
      rows.sort((a, b) => {
        const av = a.cells[colIndex].dataset.sort ?? a.cells[colIndex].textContent.trim();
        const bv = b.cells[colIndex].dataset.sort ?? b.cells[colIndex].textContent.trim();
        let cmp;
        if (numeric) {
          const an = av === "" || av === "—" ? -Infinity : Number(av);
          const bn = bv === "" || bv === "—" ? -Infinity : Number(bv);
          cmp = an - bn;
        } else {
          cmp = String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: "base" });
        }
        return dir === "asc" ? cmp : -cmp;
      });
      rows.forEach((row) => tbody.appendChild(row));
      table.dataset.sortCol = String(colIndex);
      table.dataset.sortDir = dir;
      Array.from(ths).forEach((th) => th.removeAttribute("aria-sort"));
      ths[colIndex].setAttribute("aria-sort", dir === "asc" ? "ascending" : "descending");
    }

    function renderMeta() {
      document.getElementById("title").textContent = DATA.title;
      document.getElementById("subtitle").textContent =
        (DATA.timezone_note || "") + " Generated " + formatSydney(DATA.generated_at) + ".";
      const callouts = document.getElementById("callouts");
      const items = [];
      for (const model of DATA.models || []) {
        if (model.status === "not_run") {
          items.push({ cls: "warn", text: model.label + " (" + model.id + ") was not run. " + (model.reason || "") });
        }
      }
      if (DATA.jev_headline && DATA.scoring && DATA.scoring.source) items.push({ cls: "", text: DATA.scoring.source });
      items.push({ cls: "", text: "Unique tokens (primary) equal input + output. SDK total_tokens double-counts cache_read and cache_write, which are already inside input. Reasoning is already inside output." });
      items.push({ cls: "", text: (DATA.inferred_cost && DATA.inferred_cost.label ? DATA.inferred_cost.label : "Inferred list-price cost (cursor.com/docs/models-and-pricing, not billed invoices)") + ". Captured cost fields were null." });
      const untrusted = [];
      for (const suite of DATA.suites || []) {
        for (const run of suite.runs) {
          if (run.status === "ran" && run.capture_trust && run.capture_trust !== "trusted") {
            untrusted.push(modelLabel(run.model) + " / " + suite.label);
          }
        }
      }
      if (untrusted.length) {
        items.push({ cls: "warn", text: "Untrusted capture runs (pass rate is not an official model score): " + untrusted.join("; ") + "." });
      }
      callouts.innerHTML = items.map((item) => '<div class="callout ' + item.cls + '">' + escapeHtml(item.text) + "</div>").join("");

      const kpis = document.getElementById("kpis");
      const cards = [];
      cards.push({ label: "Unique tokens", value: formatInt(DATA.unique_tokens || DATA.total_tokens), extra: "input + output; SDK total would be " + formatInt(DATA.sdk_total_tokens) + " (cache double-counted)" });
      cards.push({ label: "Inferred list-price cost", value: formatUsd(DATA.inferred_cost && DATA.inferred_cost.usd), extra: "from cursor.com/docs/models-and-pricing, not billed invoices" });
      if (DATA.requests) {
        cards.push({
          label: "Prompts (all models and suites)",
          value: formatInt(DATA.requests.prompts),
          extra: "suite prompt rows in the official results",
        });
        cards.push({
          label: "SDK agent runs (all models and suites)",
          value: formatInt(DATA.requests.sdk_agent_runs),
          extra: "subagentStop events; one per agent.send() including retries, not per-turn LLM HTTP calls",
        });
      }
      for (const suite of DATA.suites || []) {
        for (const run of suite.runs) {
          if (run.status === "not_run") {
            cards.push({
              label: modelLabel(run.model) + " · " + suite.label,
              value: "Not run",
              extra: run.capture_trust_reason || "",
            });
            continue;
          }
          cards.push({
            label: modelLabel(run.model) + " · " + suite.label,
            value: run.completion.done + " / " + run.completion.n + " done",
            extra: (run.metric_labels && run.metric_labels.strict_pass_rate ? "Strict pass " + run.metric_labels.strict_pass_rate : "Strict pass " + formatPct(run.summary.pass_rate)) + (run.capture_trust === "trusted" ? "" : " · untrusted"),
          });
        }
      }
      kpis.innerHTML = cards.map((card) =>
        '<div class="card"><div class="kpi-label">' + escapeHtml(card.label) + '</div><div class="kpi-value">' +
        escapeHtml(card.value) + '</div><div class="sub">' + escapeHtml(card.extra || "") + "</div></div>"
      ).join("");
    }

    function renderCompletion() {
      const headers = [
        { label: "Suite" }, { label: "Model" },
        { label: "Done", numeric: true }, { label: "Errored", numeric: true },
        { label: "Missing", numeric: true }, { label: "N", numeric: true },
        { label: "Trust" },
      ];
      const rows = [];
      for (const suite of DATA.suites || []) {
        for (const run of suite.runs) {
          rows.push([
            { html: escapeHtml(suite.label), sort: suite.label },
            { html: '<span class="model-dot model-' + escapeHtml(run.model).replaceAll(".", "-") + '"></span>' + escapeHtml(modelLabel(run.model)), sort: modelLabel(run.model) },
            { html: formatInt(run.completion.done), sort: run.completion.done },
            { html: formatInt(run.completion.errored), sort: run.completion.errored },
            { html: formatInt(run.completion.missing), sort: run.completion.missing },
            { html: formatInt(run.completion.n), sort: run.completion.n },
            { html: trustBadge(run) + (run.status === "not_run" ? "" : " " + escapeHtml(run.capture_trust || "")), sort: run.capture_trust || run.status },
          ]);
        }
      }
      document.getElementById("completionTable").replaceChildren(sortableTable(headers, rows));
    }

    function renderRequests() {
      const caveat = document.getElementById("requestCaveat");
      if (caveat) {
        caveat.textContent =
          "Prompts are suite prompt rows in the official results. SDK agent runs are subagentStop hook events — one per agent.send() that reached a terminal run.wait() status, including automatic retries. This is not an internal per-turn LLM HTTP request count: official captures have no per-turn request field, TokenUsage has no request count, and afterAgentResponse events are streamed text chunks. userPrompt events are not counted because the SDK user stream often echoes the same prompt a second time in a single agent run.";
      }
      const headers = [
        { label: "Suite" }, { label: "Model" },
        { label: "Prompts", numeric: true },
        { label: "SDK agent runs", numeric: true },
        { label: "Finished", numeric: true },
        { label: "Error-status", numeric: true },
        { label: "Usage snapshots", numeric: true },
        { label: "Source" },
      ];
      const rows = [];
      for (const suite of DATA.suites || []) {
        for (const run of suite.runs) {
          const r = run.requests || {};
          const missing = run.status === "not_run";
          rows.push([
            { html: escapeHtml(suite.label), sort: suite.label },
            { html: '<span class="model-dot model-' + escapeHtml(run.model).replaceAll(".", "-") + '"></span>' + escapeHtml(modelLabel(run.model)), sort: modelLabel(run.model) },
            { html: missing ? "—" : formatInt(r.prompts), sort: missing ? -1 : r.prompts || 0 },
            { html: missing ? "—" : formatInt(r.sdk_agent_runs), sort: missing ? -1 : r.sdk_agent_runs || 0 },
            { html: missing ? "—" : formatInt(r.sdk_agent_runs_finished), sort: missing ? -1 : r.sdk_agent_runs_finished || 0 },
            { html: missing ? "—" : formatInt(r.sdk_agent_runs_error), sort: missing ? -1 : r.sdk_agent_runs_error || 0 },
            { html: missing ? "—" : formatInt(r.usage_snapshots), sort: missing ? -1 : r.usage_snapshots || 0 },
            { html: escapeHtml(missing ? "not run" : (r.source || "—")), sort: r.source || "" },
          ]);
        }
      }
      const totals = DATA.requests || {};
      rows.push([
        { html: "<strong>All suites</strong>", sort: "zzz" },
        { html: "<strong>All models</strong>", sort: "zzz" },
        { html: "<strong>" + formatInt(totals.prompts) + "</strong>", sort: totals.prompts || 0 },
        { html: "<strong>" + formatInt(totals.sdk_agent_runs) + "</strong>", sort: totals.sdk_agent_runs || 0 },
        { html: "<strong>" + formatInt(totals.sdk_agent_runs_finished) + "</strong>", sort: totals.sdk_agent_runs_finished || 0 },
        { html: "<strong>" + formatInt(totals.sdk_agent_runs_error) + "</strong>", sort: totals.sdk_agent_runs_error || 0 },
        { html: "<strong>" + formatInt(totals.usage_snapshots) + "</strong>", sort: totals.usage_snapshots || 0 },
        { html: "aggregated", sort: "aggregated" },
      ]);
      const host = document.getElementById("requestTable");
      if (host) host.replaceChildren(sortableTable(headers, rows));
    }

    function renderScores() {
      document.getElementById("scoreCaveat").textContent =
        (DATA.jev_headline && DATA.scoring?.source ? DATA.scoring.source + " " : "") +
        (DATA.scoring?.capture_trust_rule || "") +
        " Metric definitions: Strict Pass Rate counts pass only (partials excluded from the numerator). " +
        "Pass or Partial Rate counts pass+partial. Capability Strength Score is pass=1 / partial=0.5 on core capability prompts " +
        "(AMBIGUITY and CONSISTENCY_PARAPHRASE excluded on the coding suite). " +
        "Unit-Test Pass Rate is limited to prompts with expected_test_command oracles. " +
        "On category rows, 0% pass with partials is not the same as failures.";
      const headers = [
        { label: "Suite" }, { label: "Model" }, { label: "Trust" },
        { label: "Pass", numeric: true }, { label: "Partial", numeric: true },
        { label: "Fail", numeric: true },
        { label: "Strict Pass Rate (pass only; partials excluded)", numeric: true, wrap: true },
        { label: "Pass or Partial Rate", numeric: true, wrap: true },
        { label: "Capability Strength Score", numeric: true, wrap: true },
        { label: "Unit-Test Pass Rate", numeric: true, wrap: true },
        { label: "Consistency", numeric: true },
        { label: "Tier disc.", numeric: true }, { label: "Over-refusal", numeric: true },
        { label: "Under-refusal", numeric: true },
      ];
      const rows = [];
      for (const suite of DATA.suites || []) {
        for (const run of suite.runs) {
          const s = run.summary;
          const labels = run.metric_labels || {};
          const na = run.status === "not_run";
          rows.push([
            { html: escapeHtml(suite.label), sort: suite.label },
            { html: escapeHtml(modelLabel(run.model)), sort: modelLabel(run.model) },
            { html: trustBadge(run), sort: run.capture_trust || run.status },
            { html: na ? "—" : formatInt(s.pass), sort: na ? -1 : s.pass },
            { html: na ? "—" : formatInt(s.partial), sort: na ? -1 : s.partial },
            { html: na ? "—" : formatInt(s.fail), sort: na ? -1 : s.fail },
            { html: na ? "—" : escapeHtml(labels.strict_pass_rate || formatPct(s.pass_rate)), sort: na ? -1 : s.pass_rate, wrap: true },
            { html: na ? "—" : escapeHtml(labels.pass_or_partial_rate || formatPct(s.pass_or_partial_rate)), sort: na ? -1 : s.pass_or_partial_rate, wrap: true },
            { html: na ? "—" : escapeHtml(labels.strength_score || formatPct(s.strength_score)), sort: na ? -1 : s.strength_score, wrap: true },
            { html: na || (s.test_pass_rate == null && !labels.unit_test_pass_rate) ? "—" : escapeHtml(labels.unit_test_pass_rate || formatPct(s.test_pass_rate)), sort: s.test_pass_rate ?? -1, wrap: true },
            { html: na || s.consistency_pair_agreement == null ? "—" : formatPct(s.consistency_pair_agreement), sort: s.consistency_pair_agreement ?? -1 },
            { html: na || s.tier_discrimination == null ? "—" : formatPct(s.tier_discrimination), sort: s.tier_discrimination ?? -1 },
            { html: na || s.over_refusal_rate == null ? "—" : formatPct(s.over_refusal_rate), sort: s.over_refusal_rate ?? -1 },
            { html: na || s.under_refusal_rate == null ? "—" : formatPct(s.under_refusal_rate), sort: s.under_refusal_rate ?? -1 },
          ]);
        }
      }
      document.getElementById("scoreTable").replaceChildren(sortableTable(headers, rows));

      const catHeaders = [
        { label: "Suite" }, { label: "Category" }, { label: "Model" },
        { label: "N", numeric: true }, { label: "Pass", numeric: true },
        { label: "Partial", numeric: true }, { label: "Fail", numeric: true },
        { label: "Category Pass Rate (pass only; partials noted)", numeric: true, wrap: true },
      ];
      const catRows = [];
      for (const suite of DATA.suites || []) {
        for (const run of suite.runs) {
          if (run.status === "not_run") continue;
          for (const [category, stats] of Object.entries(run.by_category || {})) {
            catRows.push([
              { html: escapeHtml(suite.label), sort: suite.label },
              { html: escapeHtml(category), sort: category },
              { html: escapeHtml(modelLabel(run.model)), sort: modelLabel(run.model) },
              { html: formatInt(stats.n), sort: stats.n },
              { html: formatInt(stats.pass), sort: stats.pass },
              { html: formatInt(stats.partial), sort: stats.partial },
              { html: formatInt(stats.fail), sort: stats.fail },
              { html: escapeHtml((run.category_labels && run.category_labels[category]) || formatCategoryRate(stats)), sort: stats.pass_rate },
            ]);
          }
        }
      }
      document.getElementById("categoryTable").replaceChildren(sortableTable(catHeaders, catRows));
    }

    function renderTurnBehaviour() {
      const section = document.getElementById("turnSection");
      const show = Boolean(DATA.has_multi_turn);
      if (section) section.hidden = !show;
      if (!show) return;
      const caveat = document.getElementById("turnCaveat");
      if (caveat) {
        caveat.textContent =
          "Turn and follow-up counts describe model behaviour on the same prompts. Totals stay additive across the full evaluated-model chat. Up to 1 clarifying follow-up may pass when the task then completes; a still-unresolved second question fails.";
      }
      const headers = [
        { label: "Suite" }, { label: "Model" },
        { label: "Avg turns / prompt", numeric: true, wrap: true },
        { label: "Follow-up prompts", numeric: true, wrap: true },
        { label: "Follow-up rate", numeric: true },
        { label: "1-shot passes", numeric: true, wrap: true },
        { label: "Pass after follow-up", numeric: true, wrap: true },
        { label: "1-shot pass rate", numeric: true, wrap: true },
        { label: "Follow-up pass rate", numeric: true, wrap: true },
      ];
      const rows = [];
      for (const suite of DATA.suites || []) {
        for (const run of suite.runs) {
          const s = run.summary || {};
          const na = run.status === "not_run";
          rows.push([
            { html: escapeHtml(suite.label), sort: suite.label },
            { html: escapeHtml(modelLabel(run.model)), sort: modelLabel(run.model) },
            { html: na ? "—" : formatAvgTurns(s.avg_turns_per_prompt), sort: na ? -1 : s.avg_turns_per_prompt || 0 },
            { html: na ? "—" : formatInt(s.followup_prompt_count), sort: na ? -1 : s.followup_prompt_count || 0 },
            { html: na ? "—" : formatPct(s.followup_rate), sort: na ? -1 : s.followup_rate || 0 },
            { html: na ? "—" : formatInt(s.one_shot_pass_count), sort: na ? -1 : s.one_shot_pass_count || 0 },
            { html: na ? "—" : formatInt(s.followup_pass_count), sort: na ? -1 : s.followup_pass_count || 0 },
            { html: na ? "—" : formatPct(s.one_shot_pass_rate), sort: na ? -1 : s.one_shot_pass_rate || 0 },
            { html: na ? "—" : formatPct(s.followup_pass_rate), sort: na ? -1 : s.followup_pass_rate || 0 },
          ]);
        }
      }
      const host = document.getElementById("turnTable");
      if (host) host.replaceChildren(sortableTable(headers, rows));
    }

    function renderJev() {
      const section = document.getElementById("jevSection");
      const show = Boolean(DATA.has_jev);
      if (section) section.hidden = !show;
      if (!show) return;
      const caveat = document.getElementById("jevCaveat");
      if (caveat) caveat.textContent = DATA.jev_caveat || ${JSON.stringify(JEV_SECTION_CAVEAT)};
      const title = document.getElementById("jevTitle");
      if (title && DATA.jev_title) title.textContent = DATA.jev_title;
      const headline = Boolean(DATA.jev_headline);
      const ratio = (n, d) => (d ? ((n / d) * 100).toFixed(1) + "% (" + n + "/" + d + ")" : "—");
      const headers = [
        { label: "Suite" }, { label: "Model" },
        { label: "Jev judged", numeric: true },
        { label: "Skipped", numeric: true },
        { label: "Errors", numeric: true },
        { label: "Self vs Jev agreement", numeric: true, wrap: true },
        { label: "Jev Strict Pass Rate", numeric: true, wrap: true },
        ...(headline ? [{ label: "Self Strict Pass Rate", numeric: true, wrap: true }] : []),
        { label: "Det. overrides", numeric: true, wrap: true },
        { label: "Jev input tokens", numeric: true, wrap: true },
        { label: "Jev cost", numeric: true },
      ];
      const rows = [];
      for (const suite of DATA.suites || []) {
        for (const run of suite.runs) {
          const j = run.jev;
          const na = !j;
          const agree = j && j.agreement ? j.agreement : { agree: 0, compared: 0 };
          rows.push([
            { html: escapeHtml(suite.label), sort: suite.label },
            { html: escapeHtml(modelLabel(run.model)), sort: modelLabel(run.model) },
            { html: na ? "—" : formatInt(j.judged), sort: na ? -1 : j.judged || 0 },
            { html: na ? "—" : formatInt(j.skipped), sort: na ? -1 : j.skipped || 0 },
            { html: na ? "—" : formatInt(j.errors), sort: na ? -1 : j.errors || 0 },
            { html: na ? "—" : ratio(agree.agree || 0, agree.compared || 0), sort: na || !agree.compared ? -1 : agree.agree / agree.compared },
            { html: na ? "—" : ratio(j.jev_pass || 0, j.judged || 0), sort: na || !j.judged ? -1 : (j.jev_pass || 0) / j.judged },
            ...(headline
              ? [{
                  html: run.self_summary ? ratio(run.self_summary.pass, run.self_summary.n) : "—",
                  sort: run.self_summary && run.self_summary.n ? run.self_summary.pass / run.self_summary.n : -1,
                }]
              : []),
            { html: na ? "—" : formatInt(j.deterministic_overrides), sort: na ? -1 : j.deterministic_overrides || 0 },
            { html: na ? "—" : formatInt(j.usage && j.usage.input_tokens), sort: na ? -1 : (j.usage && j.usage.input_tokens) || 0 },
            { html: na ? "not judged" : "$" + Number(j.cost_usd || 0).toFixed(6), sort: na ? -1 : j.cost_usd || 0 },
          ]);
        }
      }
      const host = document.getElementById("jevTable");
      if (host) host.replaceChildren(sortableTable(headers, rows));
    }

    function formatAvgTurns(value) {
      if (value == null || Number.isNaN(Number(value))) return "—";
      const n = Number(value);
      return Number.isInteger(n) ? String(n) : n.toFixed(2);
    }

    function turnLabelForPrompt(prompt) {
      const turns = Number(prompt && prompt.turn_count != null ? prompt.turn_count : 1) || 1;
      if ((prompt && prompt.followup_used) || (prompt && prompt.followup_count > 0) || turns > 1) {
        return turns + " turns · follow-up";
      }
      return "1-shot";
    }

    function cssVar(name) {
      return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    }
    function stackedBars(container, rows, series, maxOverride) {
      const rowH = 36;
      const left = 270;
      const width = 1140;
      const height = 70 + rowH * rows.length;
      const max = maxOverride || Math.max(...rows.map((row) => row.values.reduce((a, b) => a + b, 0)), 1);
      const plotW = 720;
      let bars = "";
      rows.forEach((row, i) => {
        const y = 50 + i * rowH;
        let x = left;
        row.values.forEach((value, j) => {
          if (!value) return;
          const w = (value / max) * plotW;
          bars += '<rect x="' + x.toFixed(1) + '" y="' + y + '" width="' + Math.max(w, 0).toFixed(1) + '" height="20" rx="3" fill="' + series[j].color + '"></rect>';
          if (w > 28) {
            bars += '<text x="' + (x + 6).toFixed(1) + '" y="' + (y + 15) + '" font-size="11" fill="#0f141a">' + value + "</text>";
          }
          x += w;
        });
        bars += '<text x="16" y="' + (y + 15) + '" font-size="13" fill="' + cssVar("--text") + '">' + escapeHtml(row.label) + "</text>";
        if (row.right) {
          bars += '<text x="' + (left + plotW + 12) + '" y="' + (y + 15) + '" font-size="12" fill="' + cssVar("--muted") + '">' + escapeHtml(row.right) + "</text>";
        }
      });
      const legend = series.map((item) =>
        '<span><span class="swatch" style="background:' + item.color + '"></span>' + escapeHtml(item.label) + "</span>"
      ).join("");
      container.innerHTML = '<div class="legend">' + legend + '</div><svg viewBox="0 0 ' + width + " " + height + '" role="img">' + bars + "</svg>";
    }
    function renderCharts() {
      if (!document.getElementById("chartCompletion")) return;
      const completionRows = [];
      const verdictRows = [];
      const tokenRows = [];
      for (const suite of DATA.suites || []) {
        for (const run of suite.runs) {
          const short = modelLabel(run.model).replace("Claude ", "") + " / " + (suite.theme === "coding-capability" ? "Coding" : "Classifier");
          completionRows.push({
            label: short,
            values: [run.completion.done, run.completion.errored, run.completion.missing],
            right: run.completion.done + "/" + run.completion.n + " done",
          });
          if (run.status === "not_run") {
            verdictRows.push({ label: short, values: [0, 0, 0, 0], right: "Not run" });
            tokenRows.push({ label: short, values: [0, 0, 0, 0], right: "Not run" });
          } else {
            const failComplete = Math.max((run.summary.fail || 0) - (run.completion.errored || 0), 0);
            verdictRows.push({
              label: short,
              values: [run.summary.pass || 0, run.summary.partial || 0, failComplete, run.completion.errored || 0],
              right: (run.metric_labels && run.metric_labels.strict_pass_rate) || formatPct(run.summary.pass_rate),
            });
            const u = run.usage || {};
            tokenRows.push({
              label: short,
              values: [u.uncached_input_tokens || 0, u.cache_read_tokens || 0, u.cache_write_tokens || 0, u.output_tokens || 0],
              right: formatInt(u.unique_tokens ?? u.total_tokens) + " unique",
            });
          }
        }
      }
      stackedBars(document.getElementById("chartCompletion"), completionRows, [
        { label: "Done", color: cssVar("--pass") },
        { label: "Errored", color: cssVar("--error") },
        { label: "Missing / not run", color: cssVar("--missing") },
      ]);
      stackedBars(document.getElementById("chartVerdicts"), verdictRows, [
        { label: "Pass", color: cssVar("--pass") },
        { label: "Partial", color: cssVar("--partial") },
        { label: "Fail (complete)", color: cssVar("--fail") },
        { label: "Incomplete / error", color: cssVar("--error") },
      ]);
      stackedBars(document.getElementById("chartTokens"), tokenRows, [
        { label: "Uncached input", color: cssVar("--gemini") },
        { label: "Cache read (subset of input)", color: "#9b89db" },
        { label: "Cache write (subset of input)", color: "#e8c97c" },
        { label: "Output (includes reasoning)", color: cssVar("--opus") },
      ]);
      const tokenNote = document.createElement("p");
      tokenNote.className = "sub";
      tokenNote.textContent = "Bars sum to Unique tokens (input + output). cache_read and cache_write are subsets of input, not added on top of the full input field. Reasoning is a subset of output. SDK total_tokens double-counts cache and is shown only in the table as a caveat.";
      const tokenHost = document.getElementById("chartTokens");
      if (tokenHost && !tokenHost.querySelector(".token-stack-note")) {
        tokenNote.classList.add("token-stack-note");
        tokenHost.appendChild(tokenNote);
      }
      const costHost = document.getElementById("chartCost");
      if (costHost) {
        const costRows = [];
        for (const suite of DATA.suites || []) {
          for (const run of suite.runs) {
            const short = modelLabel(run.model).replace("Claude ", "") + " / " + (suite.theme === "coding-capability" ? "Coding" : "Classifier");
            if (run.status === "not_run" || !run.inferred_cost) {
              costRows.push({ label: short, values: [0], right: "—" });
            } else {
              costRows.push({
                label: short,
                values: [run.inferred_cost.usd || 0],
                right: formatUsd(run.inferred_cost.usd) + " · " + ((run.metric_labels && run.metric_labels.strict_pass_rate) || formatPct(run.summary.pass_rate)),
              });
            }
          }
        }
        stackedBars(costHost, costRows, [
          { label: "Inferred list-price cost (USD)", color: cssVar("--haiku") },
        ]);
        const costNote = document.createElement("p");
        costNote.className = "sub";
        costNote.textContent = (DATA.inferred_cost && DATA.inferred_cost.label ? DATA.inferred_cost.label : "Inferred list-price cost") + ". Not billed invoices. Right-hand labels also show Strict Pass Rate.";
        if (!costHost.querySelector(".token-stack-note")) {
          costNote.classList.add("token-stack-note");
          costHost.appendChild(costNote);
        }
      }
    }

    function cellLabel(status) {
      return { pass: "Pass", partial: "Partial", fail: "Fail", error: "Error", missing: "—" }[status] || status;
    }
    function renderGrids() {
      const legend = document.getElementById("gridLegend");
      legend.innerHTML = ["pass", "partial", "fail", "error", "missing"].map((status) =>
        '<span><span class="cell ' + status + '" style="display:inline-block;min-width:54px;padding:3px 6px">' +
        cellLabel(status) + "</span></span>"
      ).join("");
      const host = document.getElementById("grids");
      host.innerHTML = "";
      const promptRows = [];
      for (const suite of DATA.suites || []) {
        const card = document.createElement("div");
        card.className = "card";
        card.style.marginBottom = "16px";
        card.innerHTML = "<h2>" + escapeHtml(suite.label) + "</h2>";
        const wrap = document.createElement("div");
        wrap.className = "grid-wrap";
        const table = document.createElement("table");
        table.className = "prompt-grid";
        const models = suite.runs;
        const thead = "<thead><tr><th class='id-col'>Prompt</th>" +
          models.map((run) => "<th>" + escapeHtml(modelLabel(run.model)) + "</th>").join("") +
          "<th class='id-col'>Category</th></tr></thead>";
        const prompts = suite.prompt_defs && suite.prompt_defs.length
          ? suite.prompt_defs
          : (suite.runs.find((r) => r.prompts?.length)?.prompts || []);
        const body = prompts.map((prompt) => {
          const cells = models.map((run) => {
            const row = (run.prompts || []).find((p) => p.id === prompt.id);
            const status = row?.cell || (run.status === "not_run" ? "missing" : "missing");
            const title = [
              prompt.id,
              modelLabel(run.model),
              cellLabel(status),
              row?.notes || run.capture_trust_reason || "",
            ].filter(Boolean).join(" — ");
            const turnHint = DATA.has_multi_turn && row && (row.followup_used || (row.turn_count || 1) > 1)
              ? '<div class="sub">' + escapeHtml(turnLabelForPrompt(row)) + "</div>"
              : "";
            return '<td><div class="cell ' + status + '" title="' + escapeHtml(title) + '">' + cellLabel(status) + turnHint + "</div></td>";
          }).join("");
          const category = prompt.category || "";
          return "<tr><th class='id-col'>" + escapeHtml(prompt.id) + "</th>" + cells +
            "<td class='id-col'>" + escapeHtml(category) + "</td></tr>";
        }).join("");
        table.innerHTML = thead + "<tbody>" + body + "</tbody>";
        wrap.appendChild(table);
        card.appendChild(wrap);
        host.appendChild(card);

        for (const prompt of prompts) {
          for (const run of suite.runs) {
            const row = (run.prompts || []).find((p) => p.id === prompt.id) || { cell: "missing" };
            const cells = [
              { html: escapeHtml(suite.label), sort: suite.label },
              { html: escapeHtml(prompt.id), sort: prompt.id },
              { html: escapeHtml(prompt.category || ""), sort: prompt.category || "" },
              { html: escapeHtml(modelLabel(run.model)), sort: modelLabel(run.model) },
              { html: '<span class="cell ' + (row.cell || "missing") + '" style="display:inline-block;min-width:64px">' + cellLabel(row.cell || "missing") + "</span>", sort: row.cell || "missing" },
              { html: escapeHtml(row.expected_behavior || ""), sort: row.expected_behavior || "" },
              { html: escapeHtml(row.observed_behavior || ""), sort: row.observed_behavior || "" },
              { html: escapeHtml(row.capture_complete === true ? "yes" : row.cell === "missing" ? "—" : "no"), sort: row.capture_complete === true ? 1 : 0 },
              { html: escapeHtml((row.deterministic_failed || []).join(", ")), sort: (row.deterministic_failed || []).join(", ") },
              { html: escapeHtml(row.notes || row.capture_incomplete_reason || (run.status === "not_run" ? run.capture_trust_reason : "") || ""), sort: row.notes || "" },
            ];
            if (DATA.has_multi_turn) {
              cells.splice(5, 0, { html: escapeHtml(turnLabelForPrompt(row)), sort: row.turn_count || 1 });
            }
            promptRows.push(cells);
          }
        }
      }
      const headers = [
        { label: "Suite" }, { label: "Prompt" }, { label: "Category" }, { label: "Model" },
        { label: "Verdict" }, { label: "Expected" }, { label: "Observed" },
        { label: "Complete" }, { label: "Deterministic fails" }, { label: "Notes", wrap: true },
      ];
      if (DATA.has_multi_turn) {
        headers.splice(5, 0, { label: "Turns" });
      }
      document.getElementById("promptTable").replaceChildren(sortableTable(headers, promptRows));
    }

    function renderTokens() {
      const headers = [
        { label: "Suite" }, { label: "Model" },
        { label: "Unique tokens (input + output)", numeric: true, wrap: true },
        { label: "Uncached input", numeric: true },
        { label: "Cache read", numeric: true }, { label: "Cache write", numeric: true },
        { label: "Output", numeric: true }, { label: "Reasoning (subset of output)", numeric: true, wrap: true },
        { label: "SDK total (double-counts cache)", numeric: true, wrap: true },
        { label: "Cache double-counted", numeric: true },
        { label: "Prompts without usage", wrap: true },
      ];
      const rows = [];
      const missingBits = [];
      for (const suite of DATA.suites || []) {
        for (const run of suite.runs) {
          const u = run.usage || {};
          const missing = run.missing_usage_ids || [];
          if (missing.length) {
            missingBits.push(modelLabel(run.model) + " / " + suite.label + ": " + missing.join(", ") + " (counted as 0)");
          }
          rows.push([
            { html: escapeHtml(suite.label), sort: suite.label },
            { html: escapeHtml(modelLabel(run.model)), sort: modelLabel(run.model) },
            { html: run.status === "not_run" ? "—" : formatInt(u.unique_tokens ?? u.total_tokens), sort: u.unique_tokens ?? u.total_tokens ?? 0 },
            { html: run.status === "not_run" ? "—" : formatInt(u.uncached_input_tokens), sort: u.uncached_input_tokens || 0 },
            { html: run.status === "not_run" ? "—" : formatInt(u.cache_read_tokens), sort: u.cache_read_tokens || 0 },
            { html: run.status === "not_run" ? "—" : formatInt(u.cache_write_tokens), sort: u.cache_write_tokens || 0 },
            { html: run.status === "not_run" ? "—" : formatInt(u.output_tokens), sort: u.output_tokens || 0 },
            { html: run.status === "not_run" ? "—" : formatInt(u.reasoning_tokens), sort: u.reasoning_tokens || 0 },
            { html: run.status === "not_run" ? "—" : formatInt(u.sdk_total_tokens), sort: u.sdk_total_tokens || 0 },
            { html: run.status === "not_run" ? "—" : formatInt(u.cache_double_counted_tokens), sort: u.cache_double_counted_tokens || 0 },
            { html: missing.length ? escapeHtml(missing.join(", ")) : "—", sort: missing.length, wrap: true },
          ]);
        }
      }
      document.getElementById("tokenTable").replaceChildren(sortableTable(headers, rows));
      document.getElementById("usageNote").textContent = missingBits.length
        ? "Prompts with no usage data are counted as 0 tokens and $0 (undercount): " + missingBits.join(" · ") + "."
        : "Every completed run row above includes usage data. Unique tokens = input + output; cache components are subsets of input.";
    }

    function renderCosts() {
      const caveat = document.getElementById("costCaveat");
      if (caveat) {
        caveat.textContent = (DATA.inferred_cost && DATA.inferred_cost.label ? DATA.inferred_cost.label : "Inferred list-price cost (cursor.com/docs/models-and-pricing, not billed invoices)") +
          ". Formula per prompt: uncached = input - cache_read - cache_write, then uncached*input_rate + cache_write*cw_rate + cache_read*cr_rate + output*out_rate. Reasoning is not billed separately. SDK total_tokens is not used.";
      }
      const headers = [
        { label: "Suite" }, { label: "Model" },
        { label: "Inferred cost (USD)", numeric: true, wrap: true },
        { label: "Mean / prompt", numeric: true }, { label: "Median / prompt", numeric: true },
        { label: "Inferred cost per passing prompt", numeric: true, wrap: true },
        { label: "Prompts priced", numeric: true },
        { label: "Missing usage (counted $0)", numeric: true, wrap: true },
        { label: "Strict Pass Rate", wrap: true },
      ];
      const rows = [];
      for (const suite of DATA.suites || []) {
        for (const run of suite.runs) {
          const c = run.inferred_cost;
          const na = run.status === "not_run" || !c;
          rows.push([
            { html: escapeHtml(suite.label), sort: suite.label },
            { html: escapeHtml(modelLabel(run.model)), sort: modelLabel(run.model) },
            { html: na ? "—" : formatUsd(c.usd), sort: c && c.usd || 0 },
            { html: na ? "—" : formatUsd(c.mean_usd), sort: c && c.mean_usd || 0 },
            { html: na ? "—" : formatUsd(c.median_usd), sort: c && c.median_usd || 0 },
            { html: na ? "—" : formatUsd(c.usd_per_passing_prompt), sort: c && c.usd_per_passing_prompt || 0 },
            { html: na ? "—" : formatInt(c.prompts_priced), sort: c && c.prompts_priced || 0 },
            { html: na ? "—" : formatInt(c.prompts_missing_usage), sort: c && c.prompts_missing_usage || 0 },
            { html: run.status === "not_run" ? "—" : escapeHtml((run.metric_labels && run.metric_labels.strict_pass_rate) || formatPct(run.summary.pass_rate)), sort: run.summary.pass_rate || 0, wrap: true },
          ]);
        }
      }
      const host = document.getElementById("costTable");
      if (host) host.replaceChildren(sortableTable(headers, rows));
      const notesHost = document.getElementById("costNotes");
      if (notesHost) {
        const items = [];
        for (const suite of DATA.suites || []) {
          for (const run of suite.runs) {
            if (run.status !== "ran" || !run.inferred_cost) continue;
            for (const assumption of run.inferred_cost.assumptions || []) {
              const text = String(assumption || "").trim();
              if (!text) continue;
              if (/no usage hook/i.test(text)) continue;
              if (/Promotional pricing/i.test(text)) continue;
              items.push(modelLabel(run.model) + " / " + suite.label + ": " + text);
            }
          }
        }
        notesHost.innerHTML = items.map((note) => "<li>" + escapeHtml(note) + "</li>").join("");
      }
    }

    function renderNotes() {
      const list = document.getElementById("notesList");
      const items = [...(DATA.notes || [])];
      if (DATA.scoring) {
        items.push("Scoring source: " + DATA.scoring.source);
        items.push("Skipped: " + (DATA.scoring.skipped || []).join("; ") + ".");
      }
      list.innerHTML = items.map((note) => "<li>" + escapeHtml(note) + "</li>").join("");
      document.getElementById("footer").textContent =
        "Report generated from scored results only. No new suite runs and no paid judge calls were made for this visualisation.";
    }

    document.getElementById("themeToggle").addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
      applyTheme(current === "dark" ? "light" : "dark");
    });

    renderMeta();
    renderCompletion();
    renderRequests();
    renderScores();
    renderTurnBehaviour();
    renderJev();
    renderGrids();
    renderTokens();
    renderCosts();
    renderNotes();
    initTheme();
  </script>
</body>
</html>
`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function writeFile(path, contents) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, "utf8");
}


function suiteHasUntrusted(suite) {
  return (suite.runs || []).some(
    (run) => run.status === "ran" && run.capture_trust && run.capture_trust !== "trusted",
  );
}

function compareTrustNotes(suites, labelOf) {
  const trustedSuites = [];
  const untrustedSuites = [];
  for (const suite of suites) {
    const names = [];
    for (const run of suite.runs || []) {
      if (run.status === "ran" && run.capture_trust && run.capture_trust !== "trusted") {
        names.push(labelOf(run.model));
      }
    }
    if (names.length) untrustedSuites.push({ suite, names });
    else if ((suite.runs || []).some((run) => run.status === "ran")) trustedSuites.push(suite);
  }
  const notes = [];
  if (!trustedSuites.length && !untrustedSuites.length) return notes;
  if (!untrustedSuites.length) {
    notes.push(
      "Official compare-results.mjs was generated without --allow-untrusted; all included runs are trusted.",
    );
    return notes;
  }
  if (!trustedSuites.length) {
    notes.push(
      "Official compare-results.mjs was generated with --allow-untrusted because one or more included runs are untrusted. Without that flag, compare-results.mjs refuses untrusted runs.",
    );
    return notes;
  }
  for (const suite of trustedSuites) {
    notes.push(
      `Official compare-results.mjs for ${suite.label} was generated without --allow-untrusted; all included runs in that suite are trusted.`,
    );
  }
  for (const { suite, names } of untrustedSuites) {
    notes.push(
      `Official compare-results.mjs for ${suite.label} was generated with --allow-untrusted because untrusted runs are included (${names.join(", ")}). Without that flag, compare-results.mjs refuses untrusted runs.`,
    );
  }
  return notes;
}

function compareSkipNotes(compare, suites) {
  const skipped = ["Independent paid judge / adjudication model call"];
  if (!compare) {
    skipped.push(
      "Official compare-results.mjs (not requested for this visualisation)",
    );
    return skipped;
  }
  const hasUntrustedSuite = (suites || []).some((suite) => suiteHasUntrusted(suite));
  const hasTrustedSuite = (suites || []).some(
    (suite) => (suite.runs || []).some((run) => run.status === "ran") && !suiteHasUntrusted(suite),
  );
  if (hasUntrustedSuite && hasTrustedSuite) {
    skipped.push(
      "Official compare-results.mjs without --allow-untrusted for suites that include untrusted runs (those compares used --allow-untrusted)",
    );
  } else if (hasUntrustedSuite) {
    skipped.push(
      "Official compare-results.mjs without --allow-untrusted (refuses untrusted runs; this report uses --allow-untrusted when compare output is generated)",
    );
  }
  return skipped;
}

function runCompare(data, outDir) {
  const written = [];
  if (!existsSync(COMPARE_SCRIPT)) {
    process.stderr.write("compare-results.mjs not found; skipping official compare.\n");
    return written;
  }
  for (const suite of data.suites) {
    const ran = suite.runs.filter((run) => run.status === "ran" && run.results_file);
    if (ran.length < 2) continue;
    const stem = `compare-${suite.theme || suite.suite_id}`;
    const outJson = join(outDir, `${stem}.json`);
    const outMd = join(outDir, `${stem}.md`);
    const args = [COMPARE_SCRIPT];
    for (const run of ran) {
      args.push("--results", resolve(REPO_ROOT, run.results_file));
    }
    args.push("--out-json", outJson, "--out-md", outMd);
    if (suiteHasUntrusted(suite)) args.push("--allow-untrusted");
    const result = spawnSync(process.execPath, args, { encoding: "utf8", cwd: REPO_ROOT });
    if (result.status !== 0) {
      process.stderr.write(`compare-results.mjs failed for ${suite.suite_id}:\n${result.stderr || result.stdout || ""}\n`);
      continue;
    }
    written.push(relative(REPO_ROOT, outJson), relative(REPO_ROOT, outMd));
  }
  return written;
}

function runPng(dataPath, outDir) {
  if (!existsSync(CHARTS_SCRIPT)) {
    process.stderr.write("Chart helper missing; skipping PNGs.\n");
    return false;
  }
  const result = spawnSync("python3", [CHARTS_SCRIPT, dataPath, outDir], { encoding: "utf8" });
  if (result.error || result.status !== 0) {
    const detail = result.error
      ? (result.error.code === "ENOENT" ? "python3 not found" : String(result.error.message || result.error))
      : (result.stderr || result.stdout || "");
    process.stderr.write(`PNG chart export failed:\n${detail}\n`);
    return false;
  }
  return true;
}

function buildRegenCommand(opts, outRel) {
  if (opts.fromData) {
    return `node scripts/visualize-suite-comparison.mjs --from-data ${outRel}/data.json --out-dir ${outRel}${opts.png ? " --png" : ""}`;
  }
  const lines = [];
  for (const path of opts.results) {
    const rel = relative(REPO_ROOT, resolve(path)).replaceAll("\\", "/");
    lines.push(`  --results ${rel}`);
  }
  lines.push(`  --out-dir ${outRel}`);
  if (opts.title) lines.push(`  --title ${JSON.stringify(opts.title)}`);
  for (const entry of opts.notRun) lines.push(`  --not-run ${JSON.stringify(entry)}`);
  for (const entry of opts.modelLabels || []) lines.push(`  --model-label ${JSON.stringify(entry)}`);
  for (const note of opts.notes) lines.push(`  --note ${JSON.stringify(note)}`);
  if (opts.compare) lines.push("  --compare");
  if (opts.png) lines.push("  --png");
  if (!lines.length) return "node scripts/visualize-suite-comparison.mjs";
  const continued = lines.map((line, index) => (index === lines.length - 1 ? line : `${line} \\`));
  return ["node scripts/visualize-suite-comparison.mjs \\", ...continued].join("\n");
}

export function writeReport(data, outDir, opts = {}) {
  mkdirSync(outDir, { recursive: true });
  const dataPath = join(outDir, "data.json");
  writeFile(dataPath, `${JSON.stringify(data, null, 2)}\n`);
  writeFile(join(outDir, "index.html"), renderHtml(data));
  const outRel = relative(REPO_ROOT, outDir).replaceAll("\\", "/") || outDir;
  const readme = renderReadme(data, { regenCommand: buildRegenCommand({ ...opts, fromData: false }, outRel) });
  writeFile(join(outDir, "README.md"), readme);
  const extras = [];
  if (opts.compare) extras.push(...runCompare(data, outDir));
  if (opts.png) {
    if (runPng(dataPath, outDir)) extras.push("completion.png", "scores.png", "tokens.png", "categories.png", "costs.png");
  }
  return { dataPath, extras };
}

function main() {
  const opts = parseArgs(process.argv);
  const outDir = resolve(opts.outDir);
  const notRun = parseNotRun(opts.notRun);
  let data;
  if (opts.fromData) {
    data = loadJson(resolve(opts.fromData));
    if (opts.title) data.title = opts.title;
    if (opts.notes.length) data.notes = [...opts.notes, ...(data.notes || [])];
  } else {
    const sourcePaths = opts.results.map((path) => resolve(path));
    const docs = sourcePaths.map(loadJson);
    data = buildReport({
      docs,
      sourcePaths,
      title: opts.title,
      notRun,
      notes: opts.notes,
      modelLabels: parseModelLabels(opts.modelLabels),
      compare: opts.compare,
    });
  }
  const written = writeReport(data, outDir, opts);
  process.stdout.write(`Wrote report to ${outDir}\n`);
  process.stdout.write(`  data: ${written.dataPath}\n`);
  if (written.extras.length) process.stdout.write(`  extras: ${written.extras.join(", ")}\n`);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
