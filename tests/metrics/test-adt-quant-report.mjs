import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  BUNDLE_SCHEMA,
  EPOCH_SCHEMA,
  PINNED_MODELS,
  TUKEY_K,
  boxplotSvg,
  buildReport,
  checkModelName,
  fmt,
  METRICS,
  modelsFromBundle,
  modelsFromEpochEntries,
  quantile,
  renderHtml,
  renderMarkdown,
  tukeyStats,
  validateEpoch,
} from "../../scripts/adt-quant-report-lib.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FIXTURE = join(ROOT, "tests/fixtures/adt-quant/mock-bundle-v1.json");
const CLI = join(ROOT, "scripts/adt-quant-report.mjs");
const bundle = () => JSON.parse(readFileSync(FIXTURE, "utf8"));


function viewBoxSize(svg) {
  const m = svg.match(/viewBox="0 0 ([0-9.]+) ([0-9.]+)"/);
  if (!m) throw new Error("no viewBox");
  return { width: Number(m[1]), height: Number(m[2]) };
}

function assertGeometryInsideViewBox(svg) {
  const { width, height } = viewBoxSize(svg);
  const attr = (tag, name) => {
    const m = tag.match(new RegExp(`${name}="([^"]+)"`));
    if (!m) throw new Error(`missing ${name} in ${tag}`);
    return Number(m[1]);
  };
  for (const [tag] of svg.matchAll(/<line\s[^>]*>/g)) {
    for (const v of [attr(tag, "x1"), attr(tag, "x2")]) {
      assert.ok(v >= 0 && v <= width, `line x ${v} outside viewBox 0..${width} in ${tag}`);
    }
    for (const v of [attr(tag, "y1"), attr(tag, "y2")]) {
      assert.ok(v >= 0 && v <= height, `line y ${v} outside viewBox 0..${height} in ${tag}`);
    }
  }
  for (const [tag] of svg.matchAll(/<rect\s[^>]*>/g)) {
    const x = attr(tag, "x");
    const y = attr(tag, "y");
    const w = attr(tag, "width");
    const h = attr(tag, "height");
    assert.ok(x >= 0 && x + w <= width, `rect x ${x}+${w}=${x + w} outside viewBox 0..${width} in ${tag}`);
    assert.ok(y >= 0 && y + h <= height, `rect y ${y}+${h}=${y + h} outside viewBox 0..${height} in ${tag}`);
  }
}


function epochWith(results, extra = {}) {
  return { schema: EPOCH_SCHEMA, asof: "2026-06-01", seed: 1, results, ...extra };
}

describe("adt-quant-report: Tukey statistics", () => {
  it("uses linear-interpolation quartiles and the standard 1.5 IQR fences", () => {
    assert.equal(TUKEY_K, 1.5);
    assert.equal(quantile([1, 2, 3, 4, 5], 0.25), 2);
    assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
    const s = tukeyStats([1, 2, 3, 4, 100]);
    assert.equal(s.q1, 2);
    assert.equal(s.median, 3);
    assert.equal(s.q3, 4);
    assert.equal(s.iqr, 2);
    assert.equal(s.fence_low, -1);
    assert.equal(s.fence_high, 7);
    assert.equal(s.whisker_high, 4);
    assert.deepEqual(s.trimmed_high, [100]);
    assert.equal(s.trimmed, 1);
    assert.equal(s.n, 5);
    assert.equal(s.max, 100, "the trimmed value stays in min/max and is counted, never dropped");
  });

  it("trims low outliers and ignores non-finite values", () => {
    const s = tukeyStats([-50, 10, 11, 12, 13, 14, Number.NaN]);
    assert.equal(s.n, 6);
    assert.deepEqual(s.trimmed_low, [-50]);
    assert.equal(s.whisker_low, 10);
  });

  it("handles empty and constant samples", () => {
    assert.equal(tukeyStats([]).n, 0);
    const c = tukeyStats([5, 5, 5]);
    assert.equal(c.iqr, 0);
    assert.equal(c.trimmed, 0);
  });
});

describe("adt-quant-report: model names carry versions", () => {
  it("accepts every pinned id and display name, suffixes, and mock ids", () => {
    for (const m of PINNED_MODELS) {
      assert.equal(checkModelName(m.id), m.id);
      for (const n of m.names) assert.equal(checkModelName(n), n);
    }
    for (const ok of ["jev-1.14.0", "mammoth-1", "elephant-1", "Grok 4.7", "Claude Opus 5.5", "mammoth-1-hosted", "elephant-1-fp8-local", "elephant-lora-abc123", "mock-decision-v1", "mock-jev-v1", "mock-llm-v1"]) {
      assert.equal(checkModelName(ok), ok);
    }
  });

  it("refuses bare family names and wrong versions", () => {
    for (const bad of ["Claude", "GPT", "Gemini", "mammoth", "elephant", "jev", "Grok 4", "elephant-2", "jev-1.14", "jev-1.14.01", "Claude Opus", "", "  "]) {
      assert.throws(() => checkModelName(bad), /model name|non-empty/, bad);
    }
    assert.throws(() => checkModelName(undefined), /non-empty/);
  });
});

describe("adt-quant-report: committed mock bundle", () => {
  it("is a real harness bundle: five pinned models, eight eval-epoch-report/1 epochs each", () => {
    const b = bundle();
    assert.equal(b.schema, BUNDLE_SCHEMA);
    assert.equal(b.mock, true);
    assert.match(b.source.commit, /^[0-9a-f]{40}$/);
    const names = b.models.map((m) => m.model);
    assert.deepEqual(names, ["jev-1.14.0", "mammoth-1", "elephant-1", "Grok 4.7", "Claude Opus 5.5"]);
    for (const m of b.models) {
      assert.equal(m.mock, true);
      assert.equal(m.impl_id, "mock-decision-v1");
      assert.equal(m.epochs.length, 8);
      for (const e of m.epochs) {
        validateEpoch(e);
        assert.match(e.sha256, /^[0-9a-f]{64}$/);
        assert.deepEqual(e.plugin_ids, ["direction", "score", "box", "regime", "news-impact", "risk-veto", "paired-pnl"]);
        assert.ok(e.results.every((r) => r.status === "ran"));
      }
    }
  });

  it("holds no raw paid-model output: every box result names a mock implementation", () => {
    for (const m of bundle().models) for (const e of m.epochs) {
      const box = e.results.find((r) => r.plugin_id === "box");
      assert.equal(box.metrics.impl_id, "mock-decision-v1");
      assert.equal(box.metrics.signed, false);
    }
  });
});

describe("adt-quant-report: report content", () => {
  const models = modelsFromBundle(bundle());
  const report = buildReport({ models, source: "test" });

  it("flags mock results and lists every model with its implementation", () => {
    assert.equal(report.mock, true);
    assert.match(report.banner, /MOCK RESULTS/);
    assert.match(report.banner, /zero paid calls/);
    const md = renderMarkdown(report);
    for (const n of ["jev-1.14.0", "mammoth-1", "elephant-1", "Grok 4.7", "Claude Opus 5.5"]) assert.ok(md.includes(`| ${n} |`), n);
    assert.ok(md.includes("mock-decision-v1 (mock)"));
  });

  it("covers every metric family with a row per model", () => {
    const families = new Set(report.metrics.map((m) => m.family));
    for (const f of ["Signal direction", "Calibration", "Chart box / image", "Regime", "News impact", "Risk veto", "Paired PnL (exploratory)"]) assert.ok(families.has(f), f);
    for (const metric of report.metrics) {
      assert.equal(metric.rows.length, 5, metric.id);
      for (const r of metric.rows) assert.ok(r.samples > 0, `${metric.id} ${r.model}`);
    }
  });

  it("spells denominators out: k of n units, samples, abstained", () => {
    const acc = report.metrics.find((m) => m.id === "direction.accuracy").rows[0];
    assert.equal(acc.denominator.total, 912);
    assert.deepEqual(acc.denominator.per_sample, [114]);
    assert.match(acc.denominator.text, /^\d+ of 912 scored items; pooled over 8 samples \(114 per sample\); 0 abstained$/);
    const regime = report.metrics.find((m) => m.id === "regime.macro_f1").rows[0];
    assert.equal(regime.samples, 16, "two folds in each of eight epochs");
    assert.match(regime.denominator.text, /classified sessions/);
    const pnl = report.metrics.find((m) => m.id === "paired.mean_net_bp").rows[0];
    assert.match(pnl.denominator.text, /^320 paired trading days; pooled over 8 samples \(40 per sample\); 0 abstained$/);
    const md = renderMarkdown(report);
    assert.match(md, /Tukey fences: Q1 - 1\.5 x IQR and Q3 \+ 1\.5 x IQR/);
    assert.match(md, /no tuned threshold/);
  });

  it("states how many values were trimmed and which", () => {
    const md = renderMarkdown(report);
    assert.match(md, /\d+ of \d+ trimmed \(/);
    assert.match(md, /0 trimmed/);
    for (const metric of report.metrics) for (const r of metric.rows) {
      assert.equal(r.stats.trimmed, r.stats.trimmed_low.length + r.stats.trimmed_high.length);
      if (r.stats.n) {
        assert.ok(r.stats.whisker_low >= r.stats.fence_low && r.stats.whisker_high <= r.stats.fence_high);
        assert.ok(r.stats.whisker_low >= r.stats.min && r.stats.whisker_high <= r.stats.max);
      }
    }
  });

  it("renders one inline SVG boxplot per metric with escaped model names", () => {
    const html = renderHtml(report);
    assert.equal((html.match(/<svg /g) || []).length, METRICS.length);
    assert.match(html, /MOCK RESULTS/);
    assert.ok(!/<script/i.test(html), "no scripts, no remote assets");
    assert.ok(!/https?:\/\//.test(html.replace(/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, "")), "no remote links");
    const svg = boxplotSvg(report.metrics[0]);
    assert.ok(svg.includes("Claude Opus 5.5"));
  });

  it("is deterministic: same input, same bytes", () => {
    const again = buildReport({ models: modelsFromBundle(bundle()), source: "test" });
    assert.equal(renderMarkdown(again), renderMarkdown(report));
    assert.equal(renderHtml(again), renderHtml(report));
    assert.equal(JSON.stringify(again), JSON.stringify(report));
  });

  it("formats values per metric kind", () => {
    assert.equal(fmt(0.289473, "pct"), "28.9%");
    assert.equal(fmt(0.265, "dec3"), "0.265");
    assert.equal(fmt(38.835248, "bp"), "38.84");
    assert.equal(fmt(null, "pct"), "n/a");
  });
});


describe("adt-quant-report: boxplot viewBox", () => {
  it("keeps every rect and line inside the viewBox when Q3 sits past the whiskers ([0, 0, 0, 1])", () => {
    const values = [0, 0, 0, 1];
    const stats = tukeyStats(values);
    assert.equal(stats.q1, 0);
    assert.equal(stats.median, 0);
    assert.equal(stats.q3, 0.25);
    assert.equal(stats.iqr, 0.25);
    assert.equal(stats.whisker_low, 0);
    assert.equal(stats.whisker_high, 0);
    assert.deepEqual(stats.trimmed_high, [1]);
    const svg = boxplotSvg({
      label: "Q3 past whiskers",
      format: "dec3",
      rows: [{ model: "jev-1.14.0", stats }],
    }, 640);
    const { width } = viewBoxSize(svg);
    assert.equal(width, 640);
    assertGeometryInsideViewBox(svg);
    const rect = svg.match(/<rect\s[^>]*>/)[0];
    const x = Number(rect.match(/x="([^"]+)"/)[1]);
    const w = Number(rect.match(/width="([^"]+)"/)[1]);
    assert.ok(x + w <= 640, `box right edge ${x + w} must stay inside a 640-wide view`);
    assert.ok(x + w < 640.0, "the overflow case used to land at x=950.5");
  });

  it("draws no fixture row outside the viewBox", () => {
    const report = buildReport({ models: modelsFromBundle(bundle()) });
    for (const metric of report.metrics) {
      if (metric.rows.every((r) => r.samples === 0)) continue;
      assertGeometryInsideViewBox(boxplotSvg(metric));
    }
  });
});

describe("adt-quant-report: skipped and unknown plugins are never passes", () => {
  const ranDirection = {
    plugin_id: "direction", status: "ran", reason: "", report_sha256: "0".repeat(64), module: "core.evals.direction", version: "1",
    metrics: { overall: { accuracy_ppm: 500000, balanced_accuracy_ppm: 500000, correct: 5, n: 10, abstained: 2 } },
  };

  it("counts a skipped plugin as skipped, not as a sample", () => {
    const skipped = { ...ranDirection, status: "skipped", reason: "module-not-landed", metrics: {} };
    const models = modelsFromEpochEntries([
      { model: "mammoth-1", epoch: epochWith([ranDirection]) },
      { model: "mammoth-1", epoch: epochWith([skipped]) },
    ]);
    const row = buildReport({ models }).metrics.find((m) => m.id === "direction.accuracy").rows[0];
    assert.equal(row.samples, 1);
    assert.equal(row.epochs_ran, 1);
    assert.equal(row.epochs_skipped, 1);
    assert.equal(row.denominator.abstained, 2);
    assert.equal(row.denominator.text, "5 of 10 scored items; pooled over 1 sample (10 per sample); 2 abstained");
  });

  it("lists plugins without an extractor with counts only", () => {
    const patterns = { plugin_id: "abstain", status: "skipped", reason: "module-not-landed", report_sha256: "", module: "core.evals.abstain", version: "1", metrics: {} };
    const models = modelsFromEpochEntries([{ model: "elephant-1", epoch: epochWith([ranDirection, patterns]) }]);
    const rep = buildReport({ models });
    assert.equal(rep.other_plugins.length, 1);
    assert.equal(rep.other_plugins[0].plugin_id, "abstain");
    assert.deepEqual(rep.other_plugins[0].per_model, [{ model: "elephant-1", ran: 0, skipped: 1, reasons: ["module-not-landed"] }]);
    assert.match(renderMarkdown(rep), /\| abstain \| elephant-1 \| 0 \| 1 \| module-not-landed \|/);
    assert.equal(rep.mock, false, "no mock marker, so no mock banner");
    assert.equal(rep.banner, null);
  });

  it("refuses a wrong schema, a bad status and a duplicate model", () => {
    assert.throws(() => validateEpoch({ schema: "other/1", results: [] }), /schema must be/);
    assert.throws(() => validateEpoch(epochWith([{ ...ranDirection, status: "passed" }])), /status must be ran or skipped/);
    assert.throws(() => modelsFromBundle({ schema: "nope" }), /bundle schema/);
    assert.throws(
      () => modelsFromBundle({ schema: BUNDLE_SCHEMA, models: [{ model: "mammoth-1", epochs: [epochWith([])] }, { model: "mammoth-1", epochs: [epochWith([])] }] }),
      /twice/,
    );
  });

  it("refuses an unversioned model name before it can be reported", () => {
    assert.throws(() => modelsFromEpochEntries([{ model: "Claude", epoch: epochWith([]) }]), /not a pinned, versioned name/);
  });
});

describe("adt-quant-report: CLI", () => {
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, https_proxy: "", http_proxy: "" } });

  it("writes README.md, index.html and data.json from the mock bundle with no network or accounts", () => {
    const out = mkdtempSync(join(tmpdir(), "adt-quant-report-"));
    try {
      const r = run(["--bundle", FIXTURE, "--out-dir", out]);
      assert.equal(r.status, 0, r.stderr);
      for (const f of ["README.md", "index.html", "data.json"]) assert.ok(existsSync(join(out, f)), f);
      const data = JSON.parse(readFileSync(join(out, "data.json"), "utf8"));
      assert.equal(data.schema, "adt-quant-report/1");
      assert.equal(data.mock, true);
      assert.match(data.source, /zotoio\/adt-quant-rsi at [0-9a-f]{40}/);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it("takes --epoch MODEL=FILE and refuses an unversioned model", () => {
    const out = mkdtempSync(join(tmpdir(), "adt-quant-report-"));
    const epochFile = join(out, "e.json");
    const first = bundle().models[0].epochs[0];
    try {
      spawnSync("bash", ["-c", `printf '%s' '${JSON.stringify(first).replace(/'/g, "'\\''")}' > ${epochFile}`]);
      const ok = run(["--epoch", `jev-1.14.0=${epochFile}`, "--out-dir", join(out, "ok")]);
      assert.equal(ok.status, 0, ok.stderr);
      const bad = run(["--epoch", `Claude=${epochFile}`, "--out-dir", join(out, "bad")]);
      assert.notEqual(bad.status, 0);
      assert.match(bad.stderr, /not a pinned, versioned name/);
      assert.ok(!existsSync(join(out, "bad")));
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it("explains missing arguments", () => {
    assert.notEqual(run([]).status, 0);
    assert.match(run(["--bundle", FIXTURE]).stderr, /--out-dir is required/);
  });

  it("library makes no network, process or clock calls", () => {
    const src = readFileSync(join(ROOT, "scripts/adt-quant-report-lib.mjs"), "utf8");
    assert.ok(!/\bfetch\(|node:http|node:https|node:net|child_process|Date\.now|new Date\(|Math\.random/.test(src));
  });
});

describe("adt-quant-report: committed sample matches the generator", () => {
  it("prompt-suites/reports/adt-quant-mock-sample is what the CLI writes from the fixture", () => {
    const out = mkdtempSync(join(tmpdir(), "adt-quant-report-"));
    try {
      const r = spawnSync(process.execPath, [CLI, "--bundle", FIXTURE, "--out-dir", out], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      for (const f of ["README.md", "index.html", "data.json"]) {
        assert.equal(readFileSync(join(out, f), "utf8"), readFileSync(join(ROOT, "prompt-suites/reports/adt-quant-mock-sample", f), "utf8"), f);
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
