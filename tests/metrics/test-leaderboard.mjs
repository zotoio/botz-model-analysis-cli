import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { resultsDoc } from "./helpers.mjs";
import {
  leaderboardMarkdown,
  rowFromResults,
  updateLeaderboard,
} from "../../skills/prompt-suite-analyse-results/scripts/update-leaderboard.mjs";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const SCRIPT = join(
  REPO_ROOT,
  "skills/prompt-suite-analyse-results/scripts/update-leaderboard.mjs",
);

describe("update-leaderboard", () => {
  it("upserts untrusted rows as flagged and ranks trusted first", () => {
    const root = mkdtempSync(join(tmpdir(), "mat-board-"));
    mkdirSync(join(root, "prompt-suites/reports"), { recursive: true });
    const trusted = resultsDoc({
      model: "composer-2.5-fast",
      trust: "trusted",
      timestamp: "2026-08-13T02:00:00",
    });
    trusted.summary.pass_rate = 0.4;
    const untrusted = resultsDoc({
      model: "claude-opus-4-8",
      trust: "untrusted",
      timestamp: "2026-08-13T03:00:00",
    });
    untrusted.summary.pass_rate = 0.9;
    untrusted.meta.capture_trust = "untrusted";

    const aPath = join(root, "prompt-suites/results/a.json");
    const bPath = join(root, "prompt-suites/results/b.json");
    mkdirSync(join(root, "prompt-suites/results"), { recursive: true });
    writeFileSync(aPath, JSON.stringify(trusted));
    writeFileSync(bPath, JSON.stringify(untrusted));

    updateLeaderboard({ repoRoot: root, resultsPath: aPath, doc: trusted });
    const second = updateLeaderboard({ repoRoot: root, resultsPath: bPath, doc: untrusted });
    assert.equal(second.index.runs.length, 2);
    assert.equal(second.index.runs[0].capture_trust, "trusted");
    assert.equal(second.index.runs[1].capture_trust, "untrusted");

    const md = readFileSync(join(root, "prompt-suites/reports/leaderboard.md"), "utf8");
    assert.match(md, /UNTRUSTED/);
    assert.match(md, /composer-2.5-fast/);
    assert.match(leaderboardMarkdown(second.index), /mini-v1/);
    const cloudRow = rowFromResults(
      {
        ...trusted,
        meta: { ...trusted.meta, eval_runtime: "sdk-cloud" },
        summary: { ...trusted.summary, total_cost_cents: 12.5 },
      },
      "x.json",
    );
    assert.equal(cloudRow.eval_model_slug, "composer-2.5-fast");
    assert.equal(cloudRow.eval_runtime, "sdk-cloud");
    assert.equal(cloudRow.total_cost_cents, 12.5);
    const cloudMd = leaderboardMarkdown({ updated_at: "2026-08-13T04:00:00Z", runs: [cloudRow] });
    assert.match(cloudMd, /\| Rank \| Eval model \| Runtime \| Pass rate \|/);
    assert.match(cloudMd, /Cost ¢/);
    assert.match(cloudMd, /sdk-cloud/);
    assert.match(cloudMd, /12\.5/);
  });

  it("CLI writes index.json under --repo-root", () => {
    const root = mkdtempSync(join(tmpdir(), "mat-board-cli-"));
    mkdirSync(join(root, "prompt-suites/results"), { recursive: true });
    const doc = resultsDoc();
    const resultsPath = join(root, "prompt-suites/results/run.json");
    writeFileSync(resultsPath, JSON.stringify(doc));
    const result = spawnSync(
      process.execPath,
      [SCRIPT, "--results", resultsPath, "--repo-root", root],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const index = JSON.parse(readFileSync(join(root, "prompt-suites/index.json"), "utf8"));
    assert.equal(index.runs.length, 1);
    assert.equal(index.runs[0].suite_id, "mini-v1");
  });
});
