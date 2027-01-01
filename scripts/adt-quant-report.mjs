#!/usr/bin/env node
/**
 * Build the ADT Quant RSI decision-model and eval results report from quant eval harness output.
 * Makes no model, network or account calls; deterministic (no wall clock in the output).
 *
 * Usage:
 *   node scripts/adt-quant-report.mjs --bundle tests/fixtures/adt-quant/mock-bundle-v1.json \
 *     --out-dir prompt-suites/reports/adt-quant-mock-sample [--title "..."] [--note "..."]
 *
 *   node scripts/adt-quant-report.mjs --epoch "jev-1.14.0=epoch-a.json" --epoch "jev-1.14.0=epoch-b.json" \
 *     --epoch "mammoth-1=epoch-c.json" --out-dir <dir>
 *
 * --bundle  an adt-quant-eval-bundle/1 file (see tests/fixtures/adt-quant/README.md)
 * --epoch   MODEL=PATH, an eval-epoch-report/1 file from `python -m core.evals.harness`; repeat a MODEL for more epochs.
 *           MODEL must be a pinned, versioned name (jev-1.14.0, mammoth-1, elephant-1, Grok 4.7, Claude Opus 5.5, ...).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildReport, modelsFromBundle, modelsFromEpochEntries, renderHtml, renderMarkdown } from "./adt-quant-report-lib.mjs";

export function usage(message = null) {
  const text = [
    "Usage: node scripts/adt-quant-report.mjs (--bundle FILE | --epoch MODEL=FILE [--epoch ...]) --out-dir DIR [--title T] [--note N]",
  ].join("\n");
  return message ? `${message}\n${text}` : text;
}

export function parseArgs(argv) {
  const opts = { bundle: null, epochs: [], outDir: null, title: null, notes: [] };
  const args = argv.slice(2);
  const value = (i, name) => {
    if (i + 1 >= args.length || args[i + 1].startsWith("--")) throw new Error(usage(`${name} needs a value`));
    return args[i + 1];
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--bundle") { opts.bundle = value(i, a); i++; }
    else if (a === "--epoch") { opts.epochs.push(value(i, a)); i++; }
    else if (a === "--out-dir") { opts.outDir = value(i, a); i++; }
    else if (a === "--title") { opts.title = value(i, a); i++; }
    else if (a === "--note") { opts.notes.push(value(i, a)); i++; }
    else if (a === "--help" || a === "-h") { opts.help = true; }
    else throw new Error(usage(`unknown option ${a}`));
  }
  return opts;
}

function loadJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function loadModels(opts) {
  if (opts.bundle && opts.epochs.length) throw new Error(usage("use --bundle or --epoch, not both"));
  if (opts.bundle) return { models: modelsFromBundle(loadJson(resolve(opts.bundle))), source: bundleSource(loadJson(resolve(opts.bundle))) };
  if (!opts.epochs.length) throw new Error(usage("one of --bundle or --epoch is required"));
  const entries = opts.epochs.map((spec) => {
    const eq = spec.lastIndexOf("=");
    if (eq <= 0) throw new Error(usage(`--epoch expects MODEL=PATH, got ${JSON.stringify(spec)}`));
    return { model: spec.slice(0, eq), epoch: loadJson(resolve(spec.slice(eq + 1))) };
  });
  return { models: modelsFromEpochEntries(entries), source: "eval-epoch-report/1 files passed with --epoch" };
}

function bundleSource(bundle) {
  const s = bundle.source;
  if (!s || typeof s !== "object") return "adt-quant-eval-bundle/1 (no provenance recorded)";
  return `${s.repo || "unknown repo"} at ${s.commit || "unknown commit"}: ${s.command || "command not recorded"}`;
}

export function writeReport(report, outDir) {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "data.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(outDir, "index.html"), renderHtml(report));
  writeFileSync(join(outDir, "README.md"), renderMarkdown(report));
}

function main() {
  const opts = parseArgs(process.argv);
  if (opts.help) { process.stdout.write(`${usage()}\n`); return; }
  if (!opts.outDir) throw new Error(usage("--out-dir is required"));
  const { models, source } = loadModels(opts);
  const report = buildReport({ models, notes: opts.notes, source, ...(opts.title ? { title: opts.title } : {}) });
  const outDir = resolve(opts.outDir);
  writeReport(report, outDir);
  process.stdout.write(`Wrote ADT Quant RSI report to ${outDir}\n  models: ${models.map((m) => m.model).join(", ")}\n  mock: ${report.mock}\n`);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try { main(); } catch (err) { process.stderr.write(`${err.message}\n`); process.exit(1); }
}
