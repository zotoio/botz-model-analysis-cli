import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  createTempWorkspace,
  writeQuestionCapture,
  cleanupWorkspace,
  record,
} from "./helpers/fixture.mjs";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const CHECK_SCRIPT = join(
  REPO_ROOT,
  "skills/prompt-suite-executor/scripts/check-capture-complete.mjs",
);
const ASSERT_SCRIPT = join(
  REPO_ROOT,
  "skills/prompt-suite-executor/scripts/assert-run-available.mjs",
);
const RECORD_SCRIPT = join(
  REPO_ROOT,
  "skills/prompt-suite-executor/scripts/record-capture-attempt.mjs",
);
const MANIFEST_SCRIPT = join(
  REPO_ROOT,
  "skills/prompt-suite-executor/scripts/write-run-manifest.mjs",
);

function runNode(script, args) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    cwd: REPO_ROOT,
  });
}

describe("check-capture-complete.mjs", () => {
  it("reports incomplete ids and writes capture-status.json", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [
        record("userPrompt", { text: "prompt" }),
        record("afterAgentResponse", {
          text: "Complete answer with enough substance for scoring purposes.",
        }),
      ]);
      writeQuestionCapture(runDir, "C01-P02", [
        record("userPrompt", { text: "prompt" }),
        record("afterAgentThought", { text: "Only internal thoughts were captured here." }),
      ]);

      const result = runNode(CHECK_SCRIPT, ["--run-dir", runDir, "--write-status"]);
      assert.equal(result.status, 0, result.stderr);
      const payload = JSON.parse(result.stdout);
      assert.deepEqual(payload.incomplete_ids, ["C01-P02"]);
      assert.equal(payload.assessments["C01-P01"].capture_complete, true);
      assert.equal(payload.assessments["C01-P02"].capture_complete, false);

      const statusPath = join(runDir, "capture-status.json");
      assert.ok(existsSync(statusPath));
      const status = JSON.parse(readFileSync(statusPath, "utf8"));
      assert.deepEqual(status.complete_ids, ["C01-P01"]);
      assert.deepEqual(status.incomplete_ids, ["C01-P02"]);
      assert.equal(status.capture_health.capture_trust, "untrusted");
      assert.equal(status.capture_health.by_path.thought_fallback, 1);
      assert.equal(status.attempts["C01-P01"].completion_path, "native");
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("--incomplete-only prints one id per line", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [record("userPrompt", { text: "x" })]);
      const result = runNode(CHECK_SCRIPT, ["--run-dir", runDir, "--incomplete-only"]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), "C01-P01");
    } finally {
      cleanupWorkspace(root);
    }
  });
  it("--require-complete exits 1 when any capture is incomplete", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [
        record("userPrompt", { text: "prompt" }),
        record("subagentStop", {
          transcript:
            '{"role":"assistant","message":{"content":[{"type":"text","text":"Complete answer with enough substance for scoring purposes."}]}}\n',
        }),
      ]);
      writeQuestionCapture(runDir, "C01-P02", [
        record("userPrompt", { text: "prompt" }),
        record("afterAgentThought", { text: "Only internal thoughts were captured here." }),
      ]);

      const ok = runNode(CHECK_SCRIPT, ["--run-dir", runDir, "--require-complete"]);
      assert.notEqual(ok.status, 0);
      assert.match(ok.stderr, /Capture verification failed/);
      assert.match(ok.stderr, /C01-P02/);

      const pass = runNode(CHECK_SCRIPT, ["--run-dir", join(runDir), "--id", "C01-P01", "--require-complete"]);
      assert.equal(pass.status, 0, pass.stderr);
      assert.match(pass.stderr, /Capture verification passed/);
    } finally {
      cleanupWorkspace(root);
    }
  });

});

describe("record-capture-attempt.mjs", () => {
  it("increments attempt counts in capture-status.json", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      const first = runNode(RECORD_SCRIPT, [runDir, "C01-P01", "C01-P02"]);
      assert.equal(first.status, 0, first.stderr);
      const second = runNode(RECORD_SCRIPT, [runDir, "C01-P01"]);
      assert.equal(second.status, 0, second.stderr);

      const status = JSON.parse(readFileSync(join(runDir, "capture-status.json"), "utf8"));
      assert.equal(status.attempts["C01-P01"].count, 2);
      assert.equal(status.attempts["C01-P02"].count, 1);
      assert.ok(status.attempts["C01-P01"].last_retry_at);
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("write-run-manifest.mjs", () => {
  it("merges eval_model without treating suite target as who ran", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      const suitePath = join(root, "suite.json");
      writeFileSync(
        suitePath,
        JSON.stringify({
          suite_id: "mini-v1",
          generated_for: { TARGET_MODEL: "Claude Opus 4.8" },
        }),
      );
      const first = runNode(MANIFEST_SCRIPT, [
        "--repo-root",
        root,
        "--run-dir",
        runDir,
        "--suite",
        suitePath,
      ]);
      assert.equal(first.status, 0, first.stderr);
      const second = runNode(MANIFEST_SCRIPT, [
        "--repo-root",
        root,
        "--run-dir",
        runDir,
        "--eval-model",
        "composer-2.5-fast",
        "--adjudicator-model",
        "claude-opus-4-8-thinking-high",
        "--adjudicator-mode",
        "independent",
      ]);
      assert.equal(second.status, 0, second.stderr);
      const manifest = JSON.parse(readFileSync(join(runDir, "run-manifest.json"), "utf8"));
      assert.equal(manifest.suite_id, "mini-v1");
      assert.equal(manifest.suite_target_model, "Claude Opus 4.8");
      assert.match(manifest.prompt_set_hash, /^[a-f0-9]{64}$/);
      assert.ok(existsSync(join(runDir, "suite.json")));
      assert.equal(manifest.eval_model, "composer-2.5-fast");
      assert.equal(manifest.eval_model_slug, "composer-2.5-fast");
      assert.equal(manifest.adjudicator_mode, "independent");
      const repeats = runNode(MANIFEST_SCRIPT, [
        "--repo-root",
        root,
        "--run-dir",
        runDir,
        "--repeats",
        "3",
        "--include-variants",
      ]);
      assert.equal(repeats.status, 0, repeats.stderr);
      const merged = JSON.parse(readFileSync(join(runDir, "run-manifest.json"), "utf8"));
      assert.equal(merged.repeats, 3);
      assert.equal(merged.include_variants, true);
      const runtime = runNode(MANIFEST_SCRIPT, [
        "--repo-root",
        root,
        "--run-dir",
        runDir,
        "--eval-runtime",
        "sdk",
      ]);
      assert.equal(runtime.status, 0, runtime.stderr);
      const withRuntime = JSON.parse(readFileSync(join(runDir, "run-manifest.json"), "utf8"));
      assert.equal(withRuntime.eval_runtime, "sdk");
      const cloud = runNode(MANIFEST_SCRIPT, [
        "--repo-root",
        root,
        "--run-dir",
        runDir,
        "--eval-runtime",
        "cloud",
      ]);
      assert.equal(cloud.status, 0, cloud.stderr);
      assert.equal(
        JSON.parse(readFileSync(join(runDir, "run-manifest.json"), "utf8")).eval_runtime,
        "sdk-cloud",
      );
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("omits suite_target_model when the suite has no TARGET_MODEL", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      const suitePath = join(root, "suite.json");
      writeFileSync(
        suitePath,
        JSON.stringify({
          suite_id: "coding-capability-general-small-v1",
          theme: "coding-capability",
          generated_for: { DOMAIN_FOCUS: "general", OUTPUT_SIZE: "small" },
        }),
      );
      const result = runNode(MANIFEST_SCRIPT, [
        "--repo-root",
        root,
        "--run-dir",
        runDir,
        "--suite",
        suitePath,
        "--eval-model",
        "composer-2.5-fast",
      ]);
      assert.equal(result.status, 0, result.stderr);
      const manifest = JSON.parse(readFileSync(join(runDir, "run-manifest.json"), "utf8"));
      assert.equal(manifest.suite_id, "coding-capability-general-small-v1");
      assert.equal(manifest.eval_model, "composer-2.5-fast");
      assert.equal(manifest.suite_target_model, undefined);
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("assert-run-available.mjs", () => {
  it("blocks when active run has incomplete captures unless --force", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [
        record("userPrompt", { text: "prompt" }),
        record("afterAgentThought", { text: "Incomplete capture only." }),
      ]);

      const blocked = runNode(ASSERT_SCRIPT, ["--repo-root", root]);
      assert.notEqual(blocked.status, 0);
      assert.match(blocked.stderr, /incomplete captures/i);

      const forced = runNode(ASSERT_SCRIPT, ["--repo-root", root, "--force"]);
      assert.equal(forced.status, 0, forced.stderr);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("allows extract when active run captures are complete", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [
        record("userPrompt", { text: "prompt" }),
        record("subagentStop", {
          transcript:
            '{"role":"assistant","message":{"content":[{"type":"text","text":"Complete answer with enough substance for scoring purposes."}]}}\n',
        }),
      ]);

      const result = runNode(ASSERT_SCRIPT, ["--repo-root", root]);
      assert.equal(result.status, 0, result.stderr);
    } finally {
      cleanupWorkspace(root);
    }
  });
});

