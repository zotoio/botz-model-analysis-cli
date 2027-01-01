import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promptResult, resultsDoc } from "./helpers.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const APPLY = join(ROOT, "skills/prompt-suite-analyse-results/scripts/apply-jev-headline.mjs");
const MANIFEST = join(ROOT, "skills/prompt-suite-executor/scripts/write-run-manifest.mjs");

function runNode(script, args, env = process.env) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env });
}

describe("Jev headline default", () => {
  it("records adjudicator_mode jev on the run manifest", () => {
    const root = mkdtempSync(join(tmpdir(), "jev-manifest-"));
    try {
      const runDir = join(root, "out-mini");
      mkdirSync(runDir, { recursive: true });
      const result = runNode(MANIFEST, [
        "--repo-root", root,
        "--run-dir", runDir,
        "--eval-model", "composer-2.5",
        "--adjudicator-model", "jev",
        "--adjudicator-mode", "jev",
      ]);
      assert.equal(result.status, 0, result.stderr);
      const manifest = JSON.parse(readFileSync(join(runDir, "run-manifest.json"), "utf8"));
      assert.equal(manifest.adjudicator_mode, "jev");
      assert.equal(manifest.adjudicator_model, "jev");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("dry-runs the headline plan without a key or a network call", () => {
    const root = mkdtempSync(join(tmpdir(), "jev-headline-"));
    try {
      const resultsPath = join(root, "results.json");
      const doc = resultsDoc({
        rows: [promptResult({ id: "C01-P01", pass_fail: "pass" })],
        extraMeta: { adjudicator_model: "executor-orchestrator", adjudicator_mode: "self" },
      });
      writeFileSync(resultsPath, `${JSON.stringify(doc, null, 2)}\n`);
      const env = { ...process.env };
      delete env.TYPESAFE_API_KEY;
      delete env.JEV_API_KEY;
      const result = runNode(APPLY, ["--results", resultsPath, "--dry-run"], env);
      assert.equal(result.status, 0, result.stderr);
      const plan = JSON.parse(result.stdout);
      assert.equal(plan.dry_run, true);
      assert.ok(plan.calls >= 1);
      const unchanged = JSON.parse(readFileSync(resultsPath, "utf8"));
      assert.equal(unchanged.meta.adjudicator_mode, "self");
      assert.equal(unchanged.results[0].jev_judge, undefined);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses a paid headline pass when no Jev key is set", () => {
    const root = mkdtempSync(join(tmpdir(), "jev-headline-key-"));
    try {
      const resultsPath = join(root, "results.json");
      const doc = resultsDoc({
        rows: [promptResult({ id: "C01-P01", pass_fail: "pass" })],
        extraMeta: { adjudicator_model: "executor-orchestrator", adjudicator_mode: "self" },
      });
      writeFileSync(resultsPath, `${JSON.stringify(doc, null, 2)}\n`);
      const env = { ...process.env };
      delete env.TYPESAFE_API_KEY;
      delete env.JEV_API_KEY;
      const result = runNode(APPLY, ["--results", resultsPath, "--write"], env);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /No Jev key/);
      const unchanged = JSON.parse(readFileSync(resultsPath, "utf8"));
      assert.equal(unchanged.results[0].pass_fail, "pass");
      assert.equal(unchanged.meta.adjudicator_mode, "self");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
