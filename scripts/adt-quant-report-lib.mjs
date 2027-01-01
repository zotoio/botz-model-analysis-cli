/**
 * ADT Quant RSI report type: decision-model and eval results.
 *
 * Consumes eval-epoch-report/1 objects written by the ADT quant eval harness
 * (zotoio/adt-quant-rsi core/evals/harness.py, `make evals`). Pure functions, stdlib only,
 * no network, no clock, no model calls: the same input always renders the same bytes.
 *
 * Mirror issue: zotoio/model-analysis-tools#8. Source card: zotoio/adt-quant-rsi#191 (P5-18).
 */

export const EPOCH_SCHEMA = "eval-epoch-report/1";
export const BUNDLE_SCHEMA = "adt-quant-eval-bundle/1";
export const REPORT_SCHEMA = "adt-quant-report/1";

/** Standard Tukey fence multiplier. Not a tuned value. */
export const TUKEY_K = 1.5;
export const QUARTILE_METHOD = "linear interpolation between order statistics (R type 7)";

/**
 * Pinned model ids and display names, copied read-only from
 * zotoio/adt-quant-rsi core/gateway/pinned-models.json (version 1). The report refuses any
 * other model label so every name carries its version.
 */
export const PINNED_MODELS = [
  { id: "grok-4.7", names: ["Grok 4.7"] },
  { id: "claude-opus-5.5", names: ["Claude Opus 5.5"] },
  { id: "claude-haiku-5.5", names: ["Claude Haiku 5.5"] },
  { id: "gpt-sol-5.6", names: ["GPT Sol 5.6"] },
  { id: "gemini-4-neon", names: ["Gemini 4 Neon"] },
  { id: "jev-1.14.0", names: ["Jev 1.14.0"] },
  { id: "mammoth-1", names: ["Mammoth 1"] },
  { id: "elephant-1", names: ["Elephant 1"] },
];

const MOCK_ID = /^mock-[a-z0-9]+(?:-[a-z0-9]+)*-v\d+$/;
const DERIVED_PREFIX = /^elephant-lora-[a-z0-9][a-z0-9-]*$/;

/** Throws unless `name` is a pinned id or display name (an id may carry a -suffix such as -fp8-local) or a mock-*-vN id. */
export function checkModelName(name) {
  if (typeof name !== "string" || !name.trim()) throw new Error("model name must be a non-empty string");
  const s = name.trim();
  if (MOCK_ID.test(s) || DERIVED_PREFIX.test(s)) return s;
  for (const m of PINNED_MODELS) {
    if (s === m.id || m.names.includes(s)) return s;
    if (s.startsWith(`${m.id}-`) && /^[a-z0-9-]+$/.test(s.slice(m.id.length + 1))) return s;
  }
  throw new Error(
    `model name ${JSON.stringify(s)} is not a pinned, versioned name ` +
      `(expected one of: ${PINNED_MODELS.map((m) => m.id).join(", ")}, display names such as "Grok 4.7", or a mock-*-vN id)`,
  );
}

/* ---------- statistics ---------- */

/** Quantile of an ascending-sorted array, linear interpolation (R type 7). */
export function quantile(sorted, p) {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const h = (sorted.length - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
}

/**
 * Tukey box statistics. Box and median use every value. Whiskers reach the most extreme
 * value inside [Q1 - 1.5*IQR, Q3 + 1.5*IQR]; values outside the fences are trimmed from the
 * drawn range and counted, never hidden.
 */
export function tukeyStats(values, k = TUKEY_K) {
  const xs = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return { n: 0, k, trimmed_low: [], trimmed_high: [], trimmed: 0 };
  const q1 = quantile(xs, 0.25);
  const median = quantile(xs, 0.5);
  const q3 = quantile(xs, 0.75);
  const iqr = q3 - q1;
  const fenceLow = q1 - k * iqr;
  const fenceHigh = q3 + k * iqr;
  const inside = xs.filter((v) => v >= fenceLow && v <= fenceHigh);
  const trimmedLow = xs.filter((v) => v < fenceLow);
  const trimmedHigh = xs.filter((v) => v > fenceHigh);
  return {
    n: xs.length,
    k,
    min: xs[0],
    q1,
    median,
    q3,
    max: xs[xs.length - 1],
    iqr,
    fence_low: fenceLow,
    fence_high: fenceHigh,
    whisker_low: inside[0],
    whisker_high: inside[inside.length - 1],
    trimmed_low: trimmedLow,
    trimmed_high: trimmedHigh,
    trimmed: trimmedLow.length + trimmedHigh.length,
  };
}

/* ---------- metric catalogue ---------- */

const ppm = (v) => (typeof v === "number" ? v / 1e6 : null);
const num = (v) => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
const get = (obj, path) => path.reduce((o, key) => (o && typeof o === "object" ? o[key] : undefined), obj);

function scoreBlock(key) {
  return (m) => get(m, [key]);
}

/**
 * Each metric reads one plugin's metrics and yields samples. A sample is one value with its
 * denominator so the report can spell out "k of n <unit>".
 *   plugin:   harness plugin id
 *   unit:     what the denominator counts
 *   format:   "pct" (0..1 shown as %), "dec3" (3 decimals), "bp" (basis points, 2 decimals)
 */
export const METRICS = [
  {
    id: "direction.accuracy", plugin: "direction", family: "Signal direction", label: "Accuracy (up/flat/down)",
    unit: "scored items", format: "pct", better: "higher",
    samples: (m) => [{ value: ppm(get(m, ["overall", "accuracy_ppm"])), num: get(m, ["overall", "correct"]), den: get(m, ["overall", "n"]), abstained: get(m, ["overall", "abstained"]) }],
  },
  {
    id: "direction.balanced_accuracy", plugin: "direction", family: "Signal direction", label: "Balanced accuracy",
    unit: "scored items", format: "pct", better: "higher",
    samples: (m) => [{ value: ppm(get(m, ["overall", "balanced_accuracy_ppm"])), num: null, den: get(m, ["overall", "n"]), abstained: get(m, ["overall", "abstained"]) }],
  },
  ...[
    ["raw_test", "raw"],
    ["platt_test", "Platt"],
    ["isotonic_test", "isotonic"],
  ].map(([key, name]) => ({
    id: `score.brier_${name.toLowerCase()}`, plugin: "score", family: "Calibration", label: `Brier score, ${name} (lower is better)`,
    unit: "held-out test items", format: "dec3", better: "lower",
    samples: (m) => { const b = scoreBlock(key)(m); return [{ value: ppm(get(b, ["brier_ppm"])), num: null, den: get(b, ["n"]), abstained: get(b, ["abstained"]) }]; },
  })),
  {
    id: "score.ece_raw", plugin: "score", family: "Calibration", label: "ECE, raw (10 equal-mass bins, lower is better)",
    unit: "held-out test items", format: "dec3", better: "lower",
    samples: (m) => [{ value: ppm(get(m, ["raw_test", "ece_ppm"])), num: null, den: get(m, ["raw_test", "n"]), abstained: get(m, ["raw_test", "abstained"]) }],
  },
  {
    id: "score.log_loss_raw", plugin: "score", family: "Calibration", label: "Log-loss, raw, nats (lower is better)",
    unit: "held-out test items", format: "dec3", better: "lower",
    samples: (m) => [{ value: ppm(get(m, ["raw_test", "log_loss_nat_ppm"])), num: null, den: get(m, ["raw_test", "n"]), abstained: get(m, ["raw_test", "abstained"]) }],
  },
  {
    id: "box.hit_rate", plugin: "box", family: "Chart box / image", label: "Box hit rate",
    unit: "chart renders", format: "pct", better: "higher",
    samples: (m) => [{ value: ppm(get(m, ["hit_rate_ppm"])), num: get(m, ["hits"]), den: get(m, ["n"]), abstained: get(m, ["abstained_box"]) }],
  },
  {
    id: "box.mean_iou", plugin: "box", family: "Chart box / image", label: "Mean IoU",
    unit: "chart renders", format: "dec3", better: "higher",
    samples: (m) => [{ value: ppm(get(m, ["mean_iou_ppm"])), num: null, den: get(m, ["n"]), abstained: get(m, ["abstained_box"]) }],
  },
  {
    id: "box.image_accuracy", plugin: "box", family: "Chart box / image", label: "Image pattern accuracy",
    unit: "chart renders", format: "pct", better: "higher",
    samples: (m) => [{ value: ppm(get(m, ["image_accuracy_ppm"])), num: get(m, ["image_correct"]), den: get(m, ["n"]), abstained: get(m, ["abstained_image"]) }],
  },
  {
    id: "regime.macro_f1", plugin: "regime", family: "Regime", label: "Macro-F1 per walk-forward fold",
    unit: "classified sessions", format: "pct", better: "higher",
    samples: (m) => (Array.isArray(m.folds) ? m.folds : []).map((f) => ({ value: ppm(f.macro_f1_ppm), num: null, den: f.n, abstained: f.abstained, fold: f.fold_id })),
  },
  {
    id: "news.spearman", plugin: "news-impact", family: "News impact", label: "Spearman rank correlation with abnormal return",
    unit: "replayed news items", format: "dec3", better: "higher",
    samples: (m) => [{ value: ppm(m.spearman_ppm), num: null, den: m.n, abstained: m.abstained }],
  },
  {
    id: "risk_veto.precision", plugin: "risk-veto", family: "Risk veto", label: "Veto precision",
    unit: "vetoes issued", format: "pct", better: "higher",
    samples: (m) => [{ value: ppm(m.precision_ppm), num: m.true_positives, den: num(m.true_positives) + num(m.false_positives), abstained: m.abstained }],
  },
  {
    id: "risk_veto.recall", plugin: "risk-veto", family: "Risk veto", label: "Veto recall",
    unit: "drawdown and gap events", format: "pct", better: "higher",
    samples: (m) => [{ value: ppm(m.recall_ppm), num: m.true_positives, den: num(m.true_positives) + num(m.false_negatives), abstained: m.abstained }],
  },
  {
    id: "paired.mean_net_bp", plugin: "paired-pnl", family: "Paired PnL (exploratory)", label: "Mean paired net PnL, basis points per day",
    unit: "paired trading days", format: "bp", better: "higher",
    samples: (m) => [{ value: num(m.mean_paired_net_bp), num: null, den: m.n_days, abstained: 0 }],
  },
];

export const KNOWN_PLUGIN_IDS = [...new Set(METRICS.map((x) => x.plugin))];

/* ---------- input handling ---------- */

export function validateEpoch(epoch, where = "epoch") {
  if (!epoch || typeof epoch !== "object" || Array.isArray(epoch)) throw new Error(`${where}: not an object`);
  if (epoch.schema !== EPOCH_SCHEMA) throw new Error(`${where}: schema must be ${EPOCH_SCHEMA}, got ${JSON.stringify(epoch.schema)}`);
  if (!Array.isArray(epoch.results)) throw new Error(`${where}: results must be an array`);
  for (const r of epoch.results) {
    if (!r || typeof r.plugin_id !== "string") throw new Error(`${where}: result without plugin_id`);
    if (r.status !== "ran" && r.status !== "skipped") throw new Error(`${where}: plugin ${r.plugin_id} status must be ran or skipped`);
  }
  return epoch;
}

/** Normalise a bundle or a list of {model, epochs} into [{model, impl_ids, mock, epochs}]. */
export function normaliseModels(models) {
  if (!Array.isArray(models) || !models.length) throw new Error("at least one model series is required");
  const seen = new Set();
  return models.map((entry, i) => {
    const model = checkModelName(entry.model);
    if (seen.has(model)) throw new Error(`model ${model} appears twice`);
    seen.add(model);
    if (!Array.isArray(entry.epochs) || !entry.epochs.length) throw new Error(`model ${model}: at least one epoch is required`);
    entry.epochs.forEach((e, j) => validateEpoch(e, `${model} epoch ${j + 1}`));
    const impl = new Set();
    for (const e of entry.epochs) {
      const box = e.results.find((r) => r.plugin_id === "box" && r.status === "ran");
      const id = box && box.metrics && box.metrics.impl_id;
      if (typeof id === "string") impl.add(id);
    }
    if (typeof entry.impl_id === "string") impl.add(entry.impl_id);
    const implIds = [...impl].sort();
    const mock = entry.mock === true || (implIds.length > 0 && implIds.every((x) => x.startsWith("mock-")));
    return { model, impl_ids: implIds, mock, epochs: entry.epochs, order: i };
  });
}

export function modelsFromBundle(bundle) {
  if (!bundle || bundle.schema !== BUNDLE_SCHEMA) throw new Error(`bundle schema must be ${BUNDLE_SCHEMA}`);
  return normaliseModels(bundle.models);
}

/** Group `model=path` style entries (repeat a model for several epochs) into model series. */
export function modelsFromEpochEntries(entries) {
  const byModel = new Map();
  for (const { model, epoch } of entries) {
    if (!byModel.has(model)) byModel.set(model, { model, epochs: [] });
    byModel.get(model).epochs.push(epoch);
  }
  return normaliseModels([...byModel.values()]);
}

/* ---------- report ---------- */

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

export function buildReport({ models, title = "ADT Quant RSI: decision-model and eval results", notes = [], source = null }) {
  const series = models;
  const anyMock = series.some((s) => s.mock);
  const metrics = [];
  for (const def of METRICS) {
    const rows = [];
    for (const s of series) {
      const values = [];
      let numSum = 0;
      let numCount = 0;
      let denSum = 0;
      let abstained = 0;
      let epochsRan = 0;
      let epochsSkipped = 0;
      let epochsMissing = 0;
      let denPerSample = new Set();
      for (const e of s.epochs) {
        const r = e.results.find((x) => x.plugin_id === def.plugin);
        if (!r) { epochsMissing += 1; continue; }
        if (r.status !== "ran") { epochsSkipped += 1; continue; }
        epochsRan += 1;
        for (const smp of def.samples(r.metrics || {})) {
          if (typeof smp.value !== "number" || !Number.isFinite(smp.value)) continue;
          values.push(smp.value);
          if (typeof smp.num === "number") { numSum += smp.num; numCount += 1; }
          if (typeof smp.den === "number") { denSum += smp.den; denPerSample.add(smp.den); }
          if (typeof smp.abstained === "number") abstained += smp.abstained;
        }
      }
      const stats = tukeyStats(values);
      rows.push({
        model: s.model,
        mock: s.mock,
        epochs_ran: epochsRan,
        epochs_skipped: epochsSkipped,
        epochs_missing: epochsMissing,
        samples: values.length,
        stats,
        values,
        denominator: {
          unit: def.unit,
          total: denSum,
          per_sample: [...denPerSample].sort((a, b) => a - b),
          numerator_total: numCount === values.length && numCount > 0 ? numSum : null,
          abstained,
          text: denominatorText(def, values.length, denSum, numCount === values.length && numCount > 0 ? numSum : null, abstained, [...denPerSample]),
        },
      });
    }
    metrics.push({ id: def.id, plugin: def.plugin, family: def.family, label: def.label, unit: def.unit, format: def.format, better: def.better, rows });
  }
  const otherPlugins = collectOtherPlugins(series);
  return {
    schema: REPORT_SCHEMA,
    title,
    mock: anyMock,
    banner: anyMock
      ? "MOCK RESULTS. Each model name labels a series that stands in for that model; every number was produced by the harness's mock decision model on seeded fixtures, with zero paid calls and zero accounts. These are not model performance numbers."
      : null,
    method: {
      tukey_k: TUKEY_K,
      fences: `Q1 - ${TUKEY_K} x IQR and Q3 + ${TUKEY_K} x IQR (the standard 1.5 IQR fences; no tuned threshold)`,
      quartiles: QUARTILE_METHOD,
      trimming: "Box and median use every value. Whiskers end at the most extreme value inside the fences. Values outside the fences are trimmed from the drawn range and counted next to each box.",
      sample_unit: "One sample is one eval-epoch value (or one walk-forward fold in one epoch for regime macro-F1). The Tukey statistics describe the spread of samples across epochs, not across items inside an epoch.",
      denominators: "Every table row spells out what its denominator counts and how many were abstained or skipped. Abstains are never scored as correct.",
      percent_note: "Rates are shown as percentages of their stated denominator; the eval harness stores them in parts per million (ppm) and the report divides by 1,000,000.",
    },
    models: series.map((s) => ({ model: s.model, impl_ids: s.impl_ids, mock: s.mock, epochs: s.epochs.length, asof: [...new Set(s.epochs.map((e) => e.asof))].sort(), seeds: s.epochs.map((e) => e.seed) })),
    metrics,
    other_plugins: otherPlugins,
    notes,
    source,
  };
}

function denominatorText(def, samples, den, numerator, abstained, perSample) {
  const parts = [];
  if (numerator != null) parts.push(`${numerator} of ${den} ${def.unit}`);
  else parts.push(`${den} ${def.unit}`);
  const per = perSample.length === 1 ? ` (${perSample[0]} per sample)` : "";
  parts.push(`pooled over ${plural(samples, "sample", "samples")}${per}`);
  parts.push(`${abstained} abstained`);
  return parts.join("; ");
}

function collectOtherPlugins(series) {
  const out = new Map();
  for (const s of series) {
    for (const e of s.epochs) {
      for (const r of e.results) {
        if (KNOWN_PLUGIN_IDS.includes(r.plugin_id)) continue;
        const key = r.plugin_id;
        if (!out.has(key)) out.set(key, { plugin_id: key, per_model: new Map() });
        const slot = out.get(key).per_model;
        if (!slot.has(s.model)) slot.set(s.model, { ran: 0, skipped: 0, reasons: new Set() });
        const c = slot.get(s.model);
        if (r.status === "ran") c.ran += 1;
        else { c.skipped += 1; if (r.reason) c.reasons.add(r.reason); }
      }
    }
  }
  return [...out.values()]
    .sort((a, b) => a.plugin_id.localeCompare(b.plugin_id))
    .map((o) => ({
      plugin_id: o.plugin_id,
      note: "No report extractor for this plugin yet. Counts only; a skipped plugin is never a pass.",
      per_model: [...o.per_model.entries()].map(([model, c]) => ({ model, ran: c.ran, skipped: c.skipped, reasons: [...c.reasons].sort() })),
    }));
}

/* ---------- formatting ---------- */

export function fmt(value, format) {
  if (value == null || !Number.isFinite(value)) return "n/a";
  switch (format) {
    case "pct": return `${(value * 100).toFixed(1)}%`;
    case "bp": return value.toFixed(2);
    default: return value.toFixed(3);
  }
}

function trimNote(stats, format) {
  if (!stats.trimmed) return "0 trimmed";
  const all = [...stats.trimmed_low, ...stats.trimmed_high].map((v) => fmt(v, format)).join(", ");
  return `${stats.trimmed} of ${stats.n} trimmed (${all})`;
}

export function renderMarkdown(report) {
  const L = [];
  L.push(`# ${report.title}`, "");
  if (report.banner) L.push(`> **${report.banner}**`, "");
  L.push("Models in this report (name with version, implementation that produced the numbers):", "");
  L.push("| Model | Implementation | Epochs | asof | Seeds |", "|---|---|---:|---|---|");
  for (const m of report.models) {
    L.push(`| ${m.model} | ${m.impl_ids.length ? m.impl_ids.join(", ") : "not recorded"}${m.mock ? " (mock)" : ""} | ${m.epochs} | ${m.asof.join(", ")} | ${m.seeds.join(", ")} |`);
  }
  L.push("", "## Method", "");
  L.push(`- Tukey fences: ${report.method.fences}.`);
  L.push(`- Quartiles: ${report.method.quartiles}.`);
  L.push(`- ${report.method.trimming}`);
  L.push(`- ${report.method.sample_unit}`);
  L.push(`- ${report.method.denominators}`);
  L.push(`- ${report.method.percent_note}`);
  L.push("- Boxplots are in `index.html` next to this file.");
  let family = null;
  for (const metric of report.metrics) {
    if (metric.rows.every((r) => r.samples === 0)) continue;
    if (metric.family !== family) { family = metric.family; L.push("", `## ${family}`); }
    L.push("", `### ${metric.label}`, "");
    L.push("| Model | Median | Q1 to Q3 | Whiskers (fences 1.5 IQR) | Trimmed | Denominator |", "|---|---:|---:|---:|---|---|");
    for (const r of metric.rows) {
      const s = r.stats;
      if (!s.n) { L.push(`| ${r.model} | n/a | n/a | n/a | n/a | no samples (${r.epochs_skipped} skipped, ${r.epochs_missing} missing epochs) |`); continue; }
      L.push(`| ${r.model} | ${fmt(s.median, metric.format)} | ${fmt(s.q1, metric.format)} to ${fmt(s.q3, metric.format)} | ${fmt(s.whisker_low, metric.format)} to ${fmt(s.whisker_high, metric.format)} | ${trimNote(s, metric.format)} | ${r.denominator.text} |`);
    }
  }
  if (report.other_plugins.length) {
    L.push("", "## Other plugins in the epochs", "");
    L.push("| Plugin | Model | Ran | Skipped | Skip reasons |", "|---|---|---:|---:|---|");
    for (const p of report.other_plugins) for (const m of p.per_model) L.push(`| ${p.plugin_id} | ${m.model} | ${m.ran} | ${m.skipped} | ${m.reasons.join("; ") || "none"} |`);
  }
  if (report.notes.length) { L.push("", "## Notes", ""); for (const n of report.notes) L.push(`- ${n}`); }
  if (report.source) { L.push("", "## Source", ""); L.push(`- ${report.source}`); }
  return `${L.join("\n")}\n`;
}

const esc = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const PALETTE = ["#6cb6ff", "#e8a87c", "#5ec9c4", "#a78bfa", "#edab4f", "#9aa8b5", "#f07178", "#3ecf8e"];

export function boxplotSvg(metric, width = 640) {
  const rows = metric.rows.filter((r) => r.stats.n);
  const rowH = 30;
  const left = 170;
  const right = 24;
  const top = 8;
  const axisH = 28;
  const height = top + rows.length * rowH + axisH;
  // Axis from whiskers, Q1, Q3 and the median. R type-7 quartiles can sit
  // outside the in-fence observations, so a whiskers-only range can push the
  // box past the viewBox. Trimmed min/max stay off the plot.
  const lo = Math.min(...rows.flatMap((r) => [r.stats.whisker_low, r.stats.q1, r.stats.median]));
  const hi = Math.max(...rows.flatMap((r) => [r.stats.whisker_high, r.stats.q3, r.stats.median]));
  const pad = hi === lo ? Math.abs(hi || 1) * 0.1 : (hi - lo) * 0.06;
  const a = lo - pad;
  const b = hi + pad;
  const x = (v) => left + ((v - a) / (b - a)) * (width - left - right);
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${esc(metric.label)} boxplots" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`];
  const ticks = 5;
  for (let i = 0; i <= ticks; i++) {
    const v = a + ((b - a) * i) / ticks;
    parts.push(`<line x1="${x(v).toFixed(1)}" y1="${top}" x2="${x(v).toFixed(1)}" y2="${top + rows.length * rowH}" stroke="#2d3846" stroke-width="1"/>`);
    parts.push(`<text x="${x(v).toFixed(1)}" y="${height - 8}" fill="#9aa8b5" font-size="11" text-anchor="middle">${esc(fmt(v, metric.format))}</text>`);
  }
  rows.forEach((r, i) => {
    const s = r.stats;
    const cy = top + i * rowH + rowH / 2;
    const color = PALETTE[i % PALETTE.length];
    parts.push(`<text x="${left - 8}" y="${cy + 4}" fill="#e7ecf1" font-size="12" text-anchor="end">${esc(r.model)}</text>`);
    parts.push(`<line x1="${x(s.whisker_low).toFixed(1)}" y1="${cy}" x2="${x(s.whisker_high).toFixed(1)}" y2="${cy}" stroke="${color}" stroke-width="1.5"/>`);
    for (const w of [s.whisker_low, s.whisker_high]) parts.push(`<line x1="${x(w).toFixed(1)}" y1="${cy - 5}" x2="${x(w).toFixed(1)}" y2="${cy + 5}" stroke="${color}" stroke-width="1.5"/>`);
    const bw = Math.max(x(s.q3) - x(s.q1), 1);
    parts.push(`<rect x="${x(s.q1).toFixed(1)}" y="${cy - 8}" width="${bw.toFixed(1)}" height="16" fill="${color}" fill-opacity="0.35" stroke="${color}" stroke-width="1.5"/>`);
    parts.push(`<line x1="${x(s.median).toFixed(1)}" y1="${cy - 8}" x2="${x(s.median).toFixed(1)}" y2="${cy + 8}" stroke="#ffffff" stroke-width="2"/>`);
    if (s.trimmed) parts.push(`<text x="${(width - right).toFixed(1)}" y="${cy + 4}" fill="#f5c542" font-size="11" text-anchor="end">${esc(`${s.trimmed} trimmed`)}</text>`);
  });
  parts.push("</svg>");
  return parts.join("");
}

export function renderHtml(report) {
  const H = [];
  H.push("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">");
  H.push(`<title>${esc(report.title)}</title>`);
  H.push("<style>body{background:#0f141a;color:#e7ecf1;font:14px/1.45 system-ui,sans-serif;margin:24px auto;max-width:980px;padding:0 16px}h1{font-size:22px}h2{margin-top:32px;border-bottom:1px solid #2d3846;padding-bottom:4px}h3{font-size:15px;margin:20px 0 6px}table{border-collapse:collapse;width:100%;font-size:12px;margin:6px 0 12px}th,td{border:1px solid #2d3846;padding:3px 6px;text-align:left}th{background:#1a212b}td.n{text-align:right;font-variant-numeric:tabular-nums}.banner{background:#3a2f10;border:1px solid #f5c542;padding:8px 12px;border-radius:4px}.muted{color:#9aa8b5}svg{background:#1a212b;border-radius:4px;max-width:100%;height:auto}</style></head><body>");
  H.push(`<h1>${esc(report.title)}</h1>`);
  if (report.banner) H.push(`<p class="banner"><strong>${esc(report.banner)}</strong></p>`);
  H.push("<table><tr><th>Model</th><th>Implementation</th><th>Epochs</th><th>asof</th><th>Seeds</th></tr>");
  for (const m of report.models) H.push(`<tr><td>${esc(m.model)}</td><td>${esc(m.impl_ids.join(", ") || "not recorded")}${m.mock ? " (mock)" : ""}</td><td class="n">${m.epochs}</td><td>${esc(m.asof.join(", "))}</td><td>${esc(m.seeds.join(", "))}</td></tr>`);
  H.push("</table>");
  H.push("<h2>Method</h2><ul>");
  for (const k of ["fences", "quartiles", "trimming", "sample_unit", "denominators", "percent_note"]) H.push(`<li>${esc(k === "fences" ? `Tukey fences: ${report.method.fences}.` : k === "quartiles" ? `Quartiles: ${report.method.quartiles}.` : report.method[k])}</li>`);
  H.push("</ul>");
  let family = null;
  for (const metric of report.metrics) {
    if (metric.rows.every((r) => r.samples === 0)) continue;
    if (metric.family !== family) { family = metric.family; H.push(`<h2>${esc(family)}</h2>`); }
    H.push(`<h3>${esc(metric.label)}</h3>`);
    H.push(boxplotSvg(metric));
    H.push("<table><tr><th>Model</th><th>Median</th><th>Q1 to Q3</th><th>Whiskers</th><th>Trimmed</th><th>Denominator</th></tr>");
    for (const r of metric.rows) {
      const s = r.stats;
      if (!s.n) { H.push(`<tr><td>${esc(r.model)}</td><td colspan="4" class="muted">no samples</td><td>${esc(`${r.epochs_skipped} skipped, ${r.epochs_missing} missing epochs`)}</td></tr>`); continue; }
      H.push(`<tr><td>${esc(r.model)}</td><td class="n">${esc(fmt(s.median, metric.format))}</td><td class="n">${esc(fmt(s.q1, metric.format))} to ${esc(fmt(s.q3, metric.format))}</td><td class="n">${esc(fmt(s.whisker_low, metric.format))} to ${esc(fmt(s.whisker_high, metric.format))}</td><td>${esc(trimNote(s, metric.format))}</td><td>${esc(r.denominator.text)}</td></tr>`);
    }
    H.push("</table>");
  }
  if (report.other_plugins.length) {
    H.push("<h2>Other plugins in the epochs</h2><table><tr><th>Plugin</th><th>Model</th><th>Ran</th><th>Skipped</th><th>Skip reasons</th></tr>");
    for (const p of report.other_plugins) for (const m of p.per_model) H.push(`<tr><td>${esc(p.plugin_id)}</td><td>${esc(m.model)}</td><td class="n">${m.ran}</td><td class="n">${m.skipped}</td><td>${esc(m.reasons.join("; ") || "none")}</td></tr>`);
    H.push("</table>");
  }
  if (report.notes.length) { H.push("<h2>Notes</h2><ul>"); for (const n of report.notes) H.push(`<li>${esc(n)}</li>`); H.push("</ul>"); }
  if (report.source) H.push(`<h2>Source</h2><p>${esc(report.source)}</p>`);
  H.push("</body></html>");
  return `${H.join("\n")}\n`;
}
