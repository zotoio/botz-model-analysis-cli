/**
 * Unique-token accounting and inferred list-price costs for prompt-suite reports.
 * Makes no model calls. Dollar figures are inferred from published list prices,
 * not billed invoices.
 *
 * Unique tokens = input + output.
 * uncached_input = input - cache_read - cache_write (floored at 0).
 * cache_read and cache_write are subsets of input; reasoning is a subset of output.
 * SDK total_tokens = input + output + cache_read + cache_write, which double-counts cache.
 */

export const COST_LABEL =
  "Inferred list-price cost (cursor.com/docs/models-and-pricing, not billed invoices)";

export const PRICING_SOURCE = {
  url: "https://cursor.com/docs/models-and-pricing",
  fetched_at_aedt: "2026-11-24 14:47 Australia/Sydney (AEDT, UTC+11)",
  fetched_at_utc: "2026-11-24T03:47:25Z",
  unit: "USD per million tokens",
  column_order: ["input", "cache_write", "cache_read", "output"],
};

/** Published USD / million tokens. cache_write is null when the page lists "—". */
export const MODEL_PRICING = {
  "gemini-4-neon": {
    page_name: "Gemini 4 Neon",
    provider: "Google",
    input: 3,
    cache_write: null,
    cache_read: 0.15,
    output: 15,
    notes: "No cache-write rate is listed on the pricing page.",
  },
  "claude-opus-5-5": {
    page_name: "Claude Opus 5.5",
    provider: "Anthropic",
    input: 4,
    cache_write: 5,
    cache_read: 0.2,
    output: 20,
    notes:
      "Regional and US-only endpoints are priced 10% higher. Inferred costs use the standard listed rates, not the regional surcharge, because residency/endpoint was not recorded.",
  },
  "gpt-5.6-sol": {
    page_name: "GPT Sol 5.6",
    provider: "OpenAI",
    input: 4,
    cache_write: 5,
    cache_read: 0.4,
    output: 20,
    notes:
      'The page lists these rates as "Promotional pricing through November 21, 2026". These runs are after 21 Nov 2026; post-promo rates may differ. Inferred costs use the rates still published on the page at fetch time.',
    long_context: {
      threshold_input: 272000,
      rates: { input: 8.0, cache_write: 10.0, cache_read: 0.8, output: 30.0 },
    },
  },
  "grok-4.7": {
    page_name: "Grok 4.7",
    provider: "Cursor",
    input: 2,
    cache_write: null,
    cache_read: 0.5,
    output: 6,
    notes:
      "Long context (>256k input tokens) is billed at 2x standard rates, up to 500k. Fast mode is 2x and was not used. No cache-write rate is listed on the pricing page.",
    long_context: { threshold_input: 256000, multiplier: 2, cap_input: 500000 },
  },
  "claude-haiku-5-5": {
    page_name: "Claude Haiku 5.5",
    provider: "Anthropic",
    input: 0.1,
    cache_write: 0.125,
    cache_read: 0.01,
    output: 0.5,
    notes:
      "Requests above 100k input tokens bill at 5x the standard rates ($0.50/M input, $0.625/M cache write, $0.05/M cache read, $2.50/M output).",
    long_context: {
      threshold_input: 100000,
      multiplier: 5,
      rates: { input: 0.5, cache_write: 0.625, cache_read: 0.05, output: 2.5 },
    },
  },
};

const USAGE_KEYS = [
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "reasoning_tokens",
  "total_tokens",
];

function asNumber(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function num(value) {
  const n = asNumber(value);
  return n == null ? 0 : n;
}

/** Normalize snake or camel usage onto snake_case counts. */
export function normalizeUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  const src = usage.usage && typeof usage.usage === "object" ? usage.usage : usage;
  const input = asNumber(src.input_tokens ?? src.inputTokens);
  const output = asNumber(src.output_tokens ?? src.outputTokens);
  const cacheRead = asNumber(src.cache_read_tokens ?? src.cacheReadTokens);
  const cacheWrite = asNumber(src.cache_write_tokens ?? src.cacheWriteTokens);
  const reasoning = asNumber(src.reasoning_tokens ?? src.reasoningTokens);
  const sdkTotal = asNumber(src.total_tokens ?? src.totalTokens);
  if (
    input == null &&
    output == null &&
    cacheRead == null &&
    cacheWrite == null &&
    reasoning == null &&
    sdkTotal == null
  ) {
    return null;
  }
  return {
    input_tokens: input,
    output_tokens: output,
    cache_read_tokens: cacheRead,
    cache_write_tokens: cacheWrite,
    reasoning_tokens: reasoning,
    sdk_total_tokens: sdkTotal,
  };
}

/**
 * Unique-token breakdown for one prompt. Returns null when usage is missing.
 * uncached_input is floored at 0 if cache components exceed input (should not happen).
 */
export function uniqueTokensFromUsage(usage) {
  const u = normalizeUsage(usage);
  if (!u) return null;
  const input = num(u.input_tokens);
  const output = num(u.output_tokens);
  const cacheRead = num(u.cache_read_tokens);
  const cacheWrite = num(u.cache_write_tokens);
  const reasoning = num(u.reasoning_tokens);
  const uncached = Math.max(0, input - cacheRead - cacheWrite);
  const unique = input + output;
  const sdkTotal =
    u.sdk_total_tokens != null
      ? u.sdk_total_tokens
      : input + output + cacheRead + cacheWrite;
  const cacheDoubleCounted = Math.max(0, sdkTotal - unique);
  return {
    input_tokens: input,
    output_tokens: output,
    cache_read_tokens: cacheRead,
    cache_write_tokens: cacheWrite,
    reasoning_tokens: reasoning,
    uncached_input_tokens: uncached,
    unique_tokens: unique,
    sdk_total_tokens: sdkTotal,
    cache_double_counted_tokens: cacheDoubleCounted,
    input_includes_cache: input >= cacheRead + cacheWrite,
    reasoning_inside_output: reasoning <= output,
  };
}

export function emptyUniqueTotals() {
  return {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    reasoning_tokens: 0,
    uncached_input_tokens: 0,
    unique_tokens: 0,
    sdk_total_tokens: 0,
    cache_double_counted_tokens: 0,
    prompts_with_usage: 0,
    prompts_missing_usage: 0,
    missing_usage_ids: [],
  };
}

export function accumulateUnique(totals, breakdown, promptId = null) {
  const out = totals || emptyUniqueTotals();
  if (!breakdown) {
    out.prompts_missing_usage += 1;
    if (promptId) out.missing_usage_ids.push(promptId);
    return out;
  }
  out.prompts_with_usage += 1;
  for (const key of [
    "input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_write_tokens",
    "reasoning_tokens",
    "uncached_input_tokens",
    "unique_tokens",
    "sdk_total_tokens",
    "cache_double_counted_tokens",
  ]) {
    out[key] += breakdown[key] || 0;
  }
  return out;
}

export function usageTotalsFromRows(rows) {
  const totals = emptyUniqueTotals();
  const missing = [];
  for (const row of rows || []) {
    const breakdown = uniqueTokensFromUsage(row?.usage);
    if (!breakdown) {
      missing.push(row?.id);
      totals.prompts_missing_usage += 1;
      if (row?.id) totals.missing_usage_ids.push(row.id);
      continue;
    }
    accumulateUnique(totals, breakdown);
  }
  return { totals, missing };
}

function resolveRates(modelId, inputTokens) {
  const pricing = MODEL_PRICING[modelId];
  if (!pricing) {
    return { rates: null, pricing: null, tier: "unpublished", tier_note: "No published list price for this model id." };
  }
  const input = num(inputTokens);
  let rates = {
    input: pricing.input,
    cache_write: pricing.cache_write,
    cache_read: pricing.cache_read,
    output: pricing.output,
  };
  let tier = "standard";
  let tierNote = null;
  const lc = pricing.long_context;
  if (lc && input > lc.threshold_input) {
    if (lc.rates) {
      rates = { ...lc.rates };
    } else if (lc.multiplier) {
      rates = {
        input: pricing.input * lc.multiplier,
        cache_write: pricing.cache_write == null ? null : pricing.cache_write * lc.multiplier,
        cache_read: pricing.cache_read * lc.multiplier,
        output: pricing.output * lc.multiplier,
      };
    }
    tier = "long_context";
    tierNote = `${pricing.page_name}: input ${input} > ${lc.threshold_input}; applied ${lc.multiplier ? lc.multiplier + "x" : "listed long-context"} rates.`;
    if (lc.cap_input && input > lc.cap_input) {
      tierNote += ` Input also exceeds the documented ${lc.cap_input} cap; inferred cost still uses the ${lc.multiplier}x rates and flags this overflow.`;
    }
  }
  return { rates, pricing, tier, tier_note: tierNote };
}

function usdFromTokens(tokens, ratePerMillion) {
  if (ratePerMillion == null) return null;
  return (num(tokens) * ratePerMillion) / 1e6;
}

/**
 * Inferred list-price cost for one prompt. Missing usage returns null cost
 * (treated as $0 in aggregates, with a missing-usage undercount flag).
 */
export function inferPromptCost(modelId, usage) {
  const breakdown = uniqueTokensFromUsage(usage);
  if (!breakdown) {
    return {
      available: false,
      usd: null,
      components: null,
      assumptions: ["No usage hook / usage fields; this prompt contributes $0 to inferred totals (undercount)."],
    };
  }
  const { rates, pricing, tier, tier_note } = resolveRates(modelId, breakdown.input_tokens);
  const assumptions = [];
  if (!pricing) {
    return {
      available: false,
      usd: null,
      components: null,
      unique: breakdown,
      assumptions: [`No published list price for ${modelId} on ${PRICING_SOURCE.url}.`],
    };
  }
  const cwRatePublished = rates.cache_write != null;
  let cwRate = rates.cache_write;
  let cwAssumed = false;
  if (!cwRatePublished && breakdown.cache_write_tokens > 0) {
    cwRate = rates.input;
    cwAssumed = true;
    assumptions.push(
      `Cache-write rate is unpublished ("—") on the pricing page; ${breakdown.cache_write_tokens} cache-write tokens were counted at the Input rate so they are not dropped.`,
    );
  }
  if (tier_note) assumptions.push(tier_note);
  if (pricing.notes) assumptions.push(pricing.notes);

  const components = {
    uncached_input_usd: usdFromTokens(breakdown.uncached_input_tokens, rates.input),
    cache_write_usd: breakdown.cache_write_tokens
      ? usdFromTokens(breakdown.cache_write_tokens, cwRate)
      : 0,
    cache_read_usd: usdFromTokens(breakdown.cache_read_tokens, rates.cache_read),
    output_usd: usdFromTokens(breakdown.output_tokens, rates.output),
  };
  const usd =
    (components.uncached_input_usd || 0) +
    (components.cache_write_usd || 0) +
    (components.cache_read_usd || 0) +
    (components.output_usd || 0);

  return {
    available: true,
    usd,
    components,
    unique: breakdown,
    rates_applied: { ...rates, cache_write: cwRate, cache_write_assumed_input: cwAssumed },
    tier,
    assumptions,
    label: COST_LABEL,
  };
}

function formatUsdPerMillion(value) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  const n = Number(value);
  if (Number.isInteger(n)) return `$${n}/M`;
  let s = n.toFixed(4).replace(/0+$/, "");
  const dec = s.split(".")[1] || "";
  if (dec.length === 1) s += "0";
  return `$${s}/M`;
}

function formatTokenK(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  if (Math.abs(n) >= 1000) return `${Math.round(n / 1000)}k`;
  return formatInt(n);
}

function billedAtTierPhrase(pricing, lc) {
  const rates = lc?.rates
    ? { ...lc.rates }
    : lc?.multiplier
      ? {
          input: pricing.input * lc.multiplier,
          cache_write: pricing.cache_write == null ? null : pricing.cache_write * lc.multiplier,
          cache_read: pricing.cache_read * lc.multiplier,
          output: pricing.output * lc.multiplier,
        }
      : null;
  const parts = [];
  if (rates) {
    if (rates.input != null) parts.push(`${formatUsdPerMillion(rates.input)} input`);
    if (rates.cache_write != null) parts.push(`${formatUsdPerMillion(rates.cache_write)} cache write`);
    if (rates.cache_read != null) parts.push(`${formatUsdPerMillion(rates.cache_read)} cache read`);
    if (rates.output != null) parts.push(`${formatUsdPerMillion(rates.output)} output`);
  }
  const mult = lc?.multiplier ? `${lc.multiplier}×` : "long-context";
  if (parts.length) return `billed at the published ${mult} tier (${parts.join(", ")})`;
  return `billed at the published ${mult} long-context tier`;
}

function residualStaticNotes(pricing, { hasTierSummary, hasCacheWriteNote }) {
  let text = (pricing?.notes || "").trim();
  if (!text) return null;
  if (hasTierSummary) {
    text = text
      .replace(/Requests above 100k input tokens bill at 5x the standard rates \([^)]*\)\./gi, "")
      .replace(/Requests above 100k input tokens bill at 5x[\s\S]*?(?:\/M output\)|output\))\./gi, "")
      .replace(/Long context \([^)]*\) is billed at 2x[^.]*\./gi, "")
      .replace(/Fast mode is 2x and was not used\./gi, "")
      .trim();
  }
  if (hasCacheWriteNote) {
    text = text.replace(/No cache-write rate is listed on the pricing page\./gi, "").trim();
  }
  text = text.replace(/\s+/g, " ").trim();
  return text || null;
}

/**
 * Collapse per-prompt debug notes (e.g. repeated "input N > threshold; applied 5x rates")
 * into one crisp sentence per topic. Per-prompt assumptions stay on each per_prompt row.
 */
export function summarizeRunAssumptions(modelId, perPrompt) {
  const pricing = MODEL_PRICING[modelId];
  const notes = [];
  const rows = perPrompt || [];
  const n = rows.length;
  const missing = rows.filter((row) =>
    (row.assumptions || []).some((note) => /no usage hook/i.test(note)),
  );
  if (missing.length) {
    const ids = missing.map((row) => row.id).filter(Boolean);
    const idBit = ids.length && ids.length <= 8 ? ` (${ids.join(", ")})` : "";
    notes.push(
      `${missing.length} of ${n} prompts have no usage hook${idBit} and contribute $0 to inferred totals (undercount).`,
    );
  }
  if (!pricing) {
    notes.push(`No published list price for ${modelId} on ${PRICING_SOURCE.url}.`);
    return notes;
  }

  const lc = pricing.long_context;
  const tiered = rows.filter((row) => row.tier === "long_context" && row.available);
  let hasTierSummary = false;
  if (lc && tiered.length) {
    const inputs = tiered.map((row) => num(row.unique?.input_tokens));
    const min = Math.min(...inputs);
    const max = Math.max(...inputs);
    const thresholdLabel = lc.threshold_input >= 1000
      ? `${Math.round(lc.threshold_input / 1000)}k`
      : String(lc.threshold_input);
    let idBit = "";
    if (tiered.length <= 3) {
      idBit = ` (${tiered
        .map((row) => `${row.id}, ${formatTokenK(row.unique?.input_tokens)} input`)
        .join("; ")})`;
    }
    const verb = tiered.length === 1 ? "was" : "were";
    let sentence = `${tiered.length} of ${n} prompts${idBit} exceeded ${thresholdLabel} input tokens`;
    if (tiered.length > 3) sentence += ` (range ${formatTokenK(min)}–${formatTokenK(max)})`;
    sentence += ` and ${verb} ${billedAtTierPhrase(pricing, lc)}`;
    if (lc.cap_input) sentence += ` (up to ${formatTokenK(lc.cap_input)})`;
    const overflow = tiered.filter((row) => lc.cap_input && num(row.unique?.input_tokens) > lc.cap_input);
    if (overflow.length) {
      sentence += `; ${overflow.length} prompt${overflow.length === 1 ? "" : "s"} also exceeded the documented ${formatTokenK(lc.cap_input)} cap (inferred cost still uses the published ${lc.multiplier || "long-context"}× rates)`;
    }
    if (/fast mode/i.test(pricing.notes || "")) sentence += "; fast mode was not used";
    sentence += ".";
    notes.push(sentence);
    hasTierSummary = true;
  }

  const cwAssumed = rows.filter((row) => row.rates_applied?.cache_write_assumed_input);
  let hasCacheWriteNote = false;
  if (cwAssumed.length) {
    const totalCw = cwAssumed.reduce((sum, row) => sum + num(row.unique?.cache_write_tokens), 0);
    notes.push(
      `Cache-write rate is unpublished ("—") on the pricing page; ${cwAssumed.length} prompt${cwAssumed.length === 1 ? "" : "s"} recorded ${formatInt(totalCw)} cache-write tokens that were counted at the Input rate so they are not dropped.`,
    );
    hasCacheWriteNote = true;
  } else if (pricing.cache_write == null) {
    notes.push("No cache-write rate is listed on the pricing page.");
    hasCacheWriteNote = true;
  }

  const leftover = residualStaticNotes(pricing, { hasTierSummary, hasCacheWriteNote });
  if (leftover) notes.push(leftover);
  return notes;
}

export function inferRunCosts(modelId, rows) {
  const perPrompt = [];
  let usd = 0;
  let promptsPriced = 0;
  let promptsMissing = 0;
  const missingIds = [];
  for (const row of rows || []) {
    const cost = inferPromptCost(modelId, row?.usage);
    perPrompt.push({ id: row?.id, pass_fail: row?.pass_fail, ...cost });
    if (!cost.available) {
      promptsMissing += 1;
      if (row?.id) missingIds.push(row.id);
    } else {
      promptsPriced += 1;
      usd += cost.usd || 0;
    }
  }
  const assumptions = summarizeRunAssumptions(modelId, perPrompt);
  const priced = perPrompt.filter((row) => row.available && row.usd != null);
  const usds = priced.map((row) => row.usd);
  const passPriced = priced.filter((row) => row.pass_fail === "pass");
  const mean = usds.length ? usds.reduce((a, b) => a + b, 0) / usds.length : null;
  const sorted = [...usds].sort((a, b) => a - b);
  const median = sorted.length
    ? sorted.length % 2
      ? sorted[(sorted.length - 1) / 2]
      : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
    : null;
  const usdPerPass = passPriced.length
    ? passPriced.reduce((sum, row) => sum + row.usd, 0) / passPriced.length
    : null;
  return {
    label: COST_LABEL,
    model: modelId,
    usd,
    prompts_priced: promptsPriced,
    prompts_missing_usage: promptsMissing,
    missing_usage_ids: missingIds,
    mean_usd: mean,
    median_usd: median,
    usd_per_passing_prompt: usdPerPass,
    passing_prompts_priced: passPriced.length,
    assumptions: [...assumptions],
    per_prompt: perPrompt,
  };
}

export function formatUsd(value, digits = 2) {
  if (value == null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const places = abs !== 0 && abs < 0.01 ? Math.max(digits, 4) : digits;
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places })}`;
}

export function formatPct(value, digits = 1) {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(digits)}%`;
}

export function formatInt(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString("en-US");
}

/** Strict pass rate: pass only; partials excluded from the numerator.
 *  Category partial breakdowns belong in the category table, not this gloss.
 */
export function formatStrictPassRate(summary, _byCategory = {}) {
  const n = summary?.n ?? 0;
  const pass = summary?.pass ?? 0;
  const rate = n ? pass / n : null;
  return `${formatPct(rate)} (${pass}/${n})`;
}

/** Short partial gloss for an outcomes table Notes cell. Never a category wall. */
export function formatPartialNote(summary, byCategory = {}) {
  const partial = summary?.partial ?? 0;
  if (!partial) return "—";
  const cats = Object.entries(byCategory || {})
    .filter(([, stats]) => (stats?.partial || 0) > 0)
    .map(([cat, stats]) => `${cat}`);
  if (cats.length === 1) return `${partial} partial (${cats[0]})`;
  return `${partial} partial`;
}

/** Pass or partial rate, with fail count in the gloss. */
export function formatPassOrPartialRate(summary) {
  const n = summary?.n ?? 0;
  const pass = summary?.pass ?? 0;
  const partial = summary?.partial ?? 0;
  const fail = summary?.fail ?? 0;
  const rate = n ? (pass + partial) / n : null;
  return `${formatPct(rate)} (${pass + partial}/${n}; ${fail} Fail)`;
}

/**
 * Capability strength score: pass=1, partial=0.5, over theme-pack core
 * capability categories (AMBIGUITY & CONSISTENCY_PARAPHRASE excluded for coding).
 */
export function formatStrengthScore(summary, prompts = [], excluded = ["AMBIGUITY", "CONSISTENCY_PARAPHRASE"]) {
  const rate = summary?.strength_score;
  const excludedSet = new Set(excluded);
  const core = (prompts || []).filter((row) => row?.category && !excludedSet.has(row.category));
  const coreN = core.length;
  const corePass = core.filter((row) => row.pass_fail === "pass").length;
  const gloss = coreN
    ? `${corePass}/${coreN} core capability prompts; ${excluded.join(" & ")} excluded`
    : `${excluded.join(" & ")} excluded`;
  return `${formatPct(rate)} (${gloss})`;
}

/** Unit-test pass rate: prompts with expected_test_command oracles only. */
export function formatUnitTestPassRate(summary, prompts = []) {
  const rows = (prompts || []).filter((row) => {
    const checks = row?.deterministic_checks || {};
    const ids = [...(checks.passed_ids || []), ...(checks.failed || []), ...(row?.deterministic_failed || [])];
    return ids.some((id) => String(id).startsWith("expected_test_command"));
  });
  const passed = rows.filter((row) => {
    const failed = row?.deterministic_checks?.failed || row?.deterministic_failed || [];
    return failed.every((id) => !String(id).startsWith("expected_test_command"));
  });
  const missing = (prompts || [])
    .filter((row) => {
      const checks = row?.deterministic_checks || {};
      const ids = [...(checks.passed_ids || []), ...(checks.failed || []), ...(row?.deterministic_failed || [])];
      return !ids.some((id) => String(id).startsWith("expected_test_command"));
    })
    .map((row) => row.id)
    .filter(Boolean);
  const rate = summary?.test_pass_rate;
  const missNote = missing.length
    ? `${missing.length} prompt${missing.length === 1 ? "" : "s"} ha${missing.length === 1 ? "s" : "ve"} no unit-test command oracle`
    : "all prompts have unit-test oracles";
  if (rate == null && !rows.length) return "— (no unit-test oracles)";
  const denom = rows.length;
  const numer = rows.length ? passed.length : null;
  const shown = numer == null ? formatPct(rate) : `${formatPct(rate ?? (denom ? numer / denom : null))} (${numer}/${denom} prompts with unit-test oracles; ${missNote})`;
  return shown;
}

/** Category pass rate with partial/fail counts so 0% pass is not mistaken for failures. */
export function formatCategoryPassRate(stats) {
  const n = stats?.n ?? 0;
  const pass = stats?.pass ?? 0;
  const partial = stats?.partial ?? 0;
  const fail = stats?.fail ?? 0;
  const rate = n ? pass / n : null;
  return `${formatPct(rate)} (${pass}/${n} pass; ${partial} partial, ${fail} fail)`;
}

export function tokenAccountingNotes({ totalsByRun = [], solPromo = false } = {}) {
  const notes = [
    "Unique tokens (primary volume metric) equal input + output. cache_read and cache_write are already included in input; reasoning is already included in output. They are shown as a breakdown of those totals, not added again.",
    "SDK total_tokens equals input + output + cache_read + cache_write and therefore double-counts cache tokens. This report shows Unique tokens as the primary figure and reports the SDK total only as a caveat.",
    `${COST_LABEL}. Captured cost fields were null. Reasoning tokens are not billed separately. Missing usage hooks contribute 0 tokens and $0, which undercounts those prompts.`,
    `List prices were read from ${PRICING_SOURCE.url} on ${PRICING_SOURCE.fetched_at_aedt}, in USD per million tokens.`,
  ];
  const missingBits = totalsByRun
    .filter((row) => (row.missing || 0) > 0)
    .map((row) => `${row.label}: ${row.missing} prompt${row.missing === 1 ? "" : "s"}`);
  if (missingBits.length) {
    notes.push(`Prompts with missing usage hooks (counted as 0 tokens / $0): ${missingBits.join("; ")}.`);
  }
  if (solPromo) {
    notes.push(
      'GPT Sol 5.6 rates are listed as "Promotional pricing through November 21, 2026". These runs are after that date; post-promo rates may differ. Inferred costs use the rates still published on the page at fetch time.',
    );
  }
  return notes;
}

export { USAGE_KEYS };
