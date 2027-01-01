import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { evalJudge, resolveEvalRunMode } from "../../src/eval-provider.mjs";
import { listResults } from "../../src/index.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ciWorkspace = join(root, "tests/fixtures/ci");
const bin = join(root, "bin/model-analysis.mjs");

describe("resolveEvalRunMode", () => {
  it("--dry-run wins over --write", () => {
    assert.deepEqual(resolveEvalRunMode({ dryRun: true, write: true }), { dryRun: true, write: false });
  });

  it("defaults to dry-run when neither flag is set", () => {
    assert.deepEqual(resolveEvalRunMode({}), { dryRun: true, write: false });
  });

  it("--write alone enables live write", () => {
    assert.deepEqual(resolveEvalRunMode({ write: true }), { dryRun: false, write: true });
  });
});

describe("eval CLI dry-run", () => {
  it("eval --dry-run --write stays dry-run and does not mutate results", () => {
    const source = listResults({ workspace: ciWorkspace })[0];
    const dir = mkdtempSync(join(tmpdir(), "mat-eval-dry-"));
    const resultsPath = join(dir, "copy-results.json");
    copyFileSync(source.path, resultsPath);
    const before = readFileSync(resultsPath, "utf8");
    const mtimeBefore = statSync(resultsPath).mtimeMs;

    const ran = spawnSync(
      process.execPath,
      [bin, "eval", "--results", resultsPath, "--dry-run", "--write"],
      { cwd: dir, encoding: "utf8", env: { ...process.env, MODEL_ANALYSIS_WORKSPACE: dir } },
    );
    assert.equal(ran.status, 0, ran.stderr || ran.stdout);
    const outer = JSON.parse(ran.stdout);
    assert.equal(outer.dryRun, true);
    assert.equal(outer.wrote, false);

    const after = readFileSync(resultsPath, "utf8");
    assert.equal(after, before);
    assert.equal(statSync(resultsPath).mtimeMs, mtimeBefore);
  });
});

describe("evalJudge honors dry-run over write", () => {
  it("returns dryRun without requiring an API key when both flags are set", async () => {
    const source = listResults({ workspace: ciWorkspace })[0];
    const dir = mkdtempSync(join(tmpdir(), "mat-eval-judge-"));
    const resultsPath = join(dir, "results.json");
    copyFileSync(source.path, resultsPath);
    const saved = {};
    for (const key of ["JEV_API_KEY", "TYPESAFE_API_KEY", "MODEL_ANALYSIS_EVAL_ENDPOINT"]) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    try {
      const out = await evalJudge({
        results: resultsPath,
        dryRun: true,
        write: true,
        workspace: dir,
        toolkit: root,
      });
      assert.equal(out.dryRun, true);
      assert.equal(out.wrote, false);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});