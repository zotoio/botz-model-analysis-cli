import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  createTempWorkspace,
  writeQuestionCapture,
  cleanupWorkspace,
  record,
} from "./helpers/fixture.mjs";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const PLAN_SCRIPT = join(
  REPO_ROOT,
  "skills/prompt-suite-executor/scripts/resolve-run-plan.mjs",
);

function runNode(args) {
  return spawnSync(process.execPath, [PLAN_SCRIPT, ...args], {
    encoding: "utf8",
    cwd: REPO_ROOT,
  });
}

const COMPLETE_STOP = {
  transcript:
    '{"role":"assistant","message":{"content":[{"type":"text","text":"Complete answer with enough substance for scoring purposes."}]}}\n',
};

describe("resolve-run-plan.mjs", () => {
  it("selects all ids on a fresh plan and incomplete ids on --resume", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [
        record("userPrompt", { text: "p1" }),
        record("subagentStop", COMPLETE_STOP),
      ]);
      writeQuestionCapture(runDir, "C01-P02", [
        record("userPrompt", { text: "p2" }),
        record("afterAgentThought", { text: "Only internal thoughts were captured here." }),
      ]);

      const all = runNode(["--repo-root", root, "--run-dir", runDir]);
      assert.equal(all.status, 0, all.stderr);
      const allPlan = JSON.parse(all.stdout);
      assert.deepEqual(allPlan.dispatch_ids, ["C01-P01", "C01-P02"]);
      assert.equal(allPlan.reason, "all");

      const resume = runNode(["--repo-root", root, "--run-dir", runDir, "--resume"]);
      assert.equal(resume.status, 0, resume.stderr);
      const resumePlan = JSON.parse(resume.stdout);
      assert.equal(resumePlan.mode, "resume");
      assert.deepEqual(resumePlan.dispatch_ids, ["C01-P02"]);
      assert.equal(resumePlan.reason, "resume-incomplete");
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("dispatches explicit --ids even when complete", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [
        record("userPrompt", { text: "p1" }),
        record("subagentStop", COMPLETE_STOP),
      ]);
      writeQuestionCapture(runDir, "C01-P02", [
        record("userPrompt", { text: "p2" }),
        record("subagentStop", COMPLETE_STOP),
      ]);

      const result = runNode([
        "--repo-root",
        root,
        "--run-dir",
        runDir,
        "--resume",
        "--ids",
        "C01-P01",
      ]);
      assert.equal(result.status, 0, result.stderr);
      const plan = JSON.parse(result.stdout);
      assert.deepEqual(plan.dispatch_ids, ["C01-P01"]);
      assert.equal(plan.reason, "explicit-ids");
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("--dispatch-only prints ids and --activate writes .active-run", () => {
    const { root, runDir, runRel } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [
        record("userPrompt", { text: "p1" }),
        record("afterAgentThought", { text: "Only internal thoughts were captured here." }),
      ]);
      const result = runNode([
        "--repo-root",
        root,
        "--run-dir",
        runDir,
        "--resume",
        "--activate",
        "--dispatch-only",
      ]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), "C01-P01");
      assert.equal(
        readFileSync(join(root, "prompt-suites/output/.active-run"), "utf8").trim(),
        runRel,
      );
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("treats ids as incomplete when complete_attempts is below manifest repeats", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [
        record("userPrompt", { text: "p1" }),
        record("subagentStop", COMPLETE_STOP),
      ]);
      writeFileSync(
        join(runDir, "run-manifest.json"),
        JSON.stringify({ repeats: 2, include_variants: false }),
      );

      const resume = runNode(["--repo-root", root, "--run-dir", runDir, "--resume"]);
      assert.equal(resume.status, 0, resume.stderr);
      const plan = JSON.parse(resume.stdout);
      assert.deepEqual(plan.dispatch_ids, ["C01-P01"]);
      assert.equal(plan.reason, "resume-incomplete");
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("rejects unknown ids", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [record("userPrompt", { text: "p1" })]);
      const result = runNode(["--repo-root", root, "--run-dir", runDir, "--ids", "C99-P99"]);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /not in run/);
    } finally {
      cleanupWorkspace(root);
    }
  });
});
