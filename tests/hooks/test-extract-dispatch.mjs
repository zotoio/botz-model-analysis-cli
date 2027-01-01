import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  lookupPromptIdByPromptText,
  resetRunState,
} from "../../hooks/save-agent-payload-lib.mjs";
import { createTempWorkspace, cleanupWorkspace } from "./helpers/fixture.mjs";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const EXTRACT_SCRIPT = join(
  REPO_ROOT,
  "skills/prompt-suite-executor/scripts/extract-prompts.sh",
);
const PREPARE_SCRIPT = join(
  REPO_ROOT,
  "skills/prompt-suite-executor/scripts/prepare-dispatch.sh",
);
const FIXTURE_SUITE = join(REPO_ROOT, "tests/fixtures/minimal-suite.json");
const LIVE_ACTIVE_RUN = join(REPO_ROOT, "prompt-suites/output/.active-run");
const LIVE_HOOK_STATE = join(REPO_ROOT, "hooks/state/prompt-ids.json");

function runBash(script, args, workspaceRoot) {
  return spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    cwd: REPO_ROOT,
    env: { ...process.env, CURSOR_PROJECT_DIR: workspaceRoot },
  });
}

function snapshotLiveRouting() {
  return {
    active: existsSync(LIVE_ACTIVE_RUN) ? readFileSync(LIVE_ACTIVE_RUN, "utf8") : null,
    state: existsSync(LIVE_HOOK_STATE) ? readFileSync(LIVE_HOOK_STATE, "utf8") : null,
  };
}

function assertLiveRoutingUnchanged(before) {
  const after = snapshotLiveRouting();
  assert.equal(after.active, before.active);
  assert.equal(after.state, before.state);
}

describe("extract-prompts.sh", () => {
  it("creates a run directory with prompt subdirs and prints repo-relative path", () => {
    const { root } = createTempWorkspace();
    const before = snapshotLiveRouting();
    try {
      const result = runBash(EXTRACT_SCRIPT, [FIXTURE_SUITE, "--force"], root);
      assert.equal(result.status, 0, result.stderr || result.stdout);

      const runRel = result.stdout.trim().split("\n").at(-1);
      assert.match(runRel, /^prompt-suites\/output\/out-minimal-suite-\d{8}-\d{6}(?:-\d+)?$/);

      const runDir = join(root, runRel);
      assert.ok(existsSync(runDir));
      assert.equal(existsSync(join(REPO_ROOT, runRel)), false);
      assert.ok(existsSync(join(runDir, "C01-P01", "prompt.txt")));
      assert.ok(existsSync(join(runDir, "C01-P02", "prompt.txt")));
      assert.ok(existsSync(join(runDir, "C01-P01", "scratch")));
      assert.ok(existsSync(join(runDir, "C01-P02", "scratch")));
      assert.equal(existsSync(join(runDir, "scratch")), false);
      assert.ok(existsSync(join(runDir, "bare-workspace", ".gitkeep")));

      const suite = JSON.parse(readFileSync(FIXTURE_SUITE, "utf8"));
      for (const prompt of suite.prompts) {
        const text = readFileSync(join(runDir, prompt.id, "prompt.txt"), "utf8");
        assert.equal(text, prompt.prompt);
      }

      const activeRun = readFileSync(join(root, "prompt-suites/output/.active-run"), "utf8").trim();
      assert.equal(activeRun, runRel);

      const manifest = JSON.parse(readFileSync(join(runDir, "run-manifest.json"), "utf8"));
      assert.equal(manifest.suite_id, "minimal-test-v1");
      assert.equal(manifest.suite_json, "tests/fixtures/minimal-suite.json");
      assert.equal(manifest.suite_snapshot, `${runRel}/suite.json`);
      assert.match(manifest.prompt_set_hash, /^[a-f0-9]{64}$/);
      assert.ok(existsSync(join(runDir, "suite.json")));
      assert.equal(manifest.run_dir, runRel);
      assert.equal(
        readFileSync(join(runDir, "C01-P01", "variant-1.txt"), "utf8"),
        "Write a hello-world function in JavaScript.",
      );
      assert.equal(existsSync(join(runDir, "C01-P02", "variant-1.txt")), false);
      assertLiveRoutingUnchanged(before);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("copies a frozen snapshot with --from-run and keeps the same prompt_set_hash", () => {
    const { root } = createTempWorkspace();
    const before = snapshotLiveRouting();
    try {
      const first = runBash(EXTRACT_SCRIPT, [FIXTURE_SUITE, "--force"], root);
      assert.equal(first.status, 0, first.stderr || first.stdout);
      const firstRel = first.stdout.trim().split("\n").at(-1);
      const firstManifest = JSON.parse(
        readFileSync(join(root, firstRel, "run-manifest.json"), "utf8"),
      );

      const second = runBash(EXTRACT_SCRIPT, ["--from-run", firstRel, "--force"], root);
      assert.equal(second.status, 0, second.stderr || second.stdout);
      const secondRel = second.stdout.trim().split("\n").at(-1);
      assert.match(secondRel, /^prompt-suites\/output\/out-minimal-suite-\d{8}-\d{6}(?:-\d+)?$/);
      assert.notEqual(secondRel, firstRel);
      const secondDir = join(root, secondRel);
      const secondManifest = JSON.parse(readFileSync(join(secondDir, "run-manifest.json"), "utf8"));
      assert.equal(secondManifest.prompt_set_hash, firstManifest.prompt_set_hash);
      assert.equal(secondManifest.suite_json, "tests/fixtures/minimal-suite.json");
      assert.equal(secondManifest.source_run_dir, firstRel);
      assert.ok(existsSync(join(secondDir, "suite.json")));
      assert.ok(existsSync(join(secondDir, "C01-P01", "prompt.txt")));
      assert.equal(existsSync(join(REPO_ROOT, secondRel)), false);
      assertLiveRoutingUnchanged(before);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("does not touch repo hook routing or .active-run when CURSOR_PROJECT_DIR is a temp workspace", () => {
    const { root } = createTempWorkspace();
    const before = snapshotLiveRouting();
    try {
      const result = runBash(EXTRACT_SCRIPT, [FIXTURE_SUITE, "--force"], root);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      const runRel = result.stdout.trim().split("\n").at(-1);
      assert.ok(existsSync(join(root, runRel)));
      assert.equal(existsSync(join(REPO_ROOT, runRel)), false);
      assertLiveRoutingUnchanged(before);
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("prepare-dispatch.sh", () => {
  it("prints raw prompt text and registers dispatch hash for hook routing", () => {
    const { root } = createTempWorkspace();
    const before = snapshotLiveRouting();
    try {
      const extract = runBash(EXTRACT_SCRIPT, [FIXTURE_SUITE, "--force"], root);
      assert.equal(extract.status, 0, extract.stderr);
      const runRel = extract.stdout.trim().split("\n").at(-1);
      const runDir = join(root, runRel);

      resetRunState([root]);
      const dispatch = runBash(PREPARE_SCRIPT, [runRel, "C01-P01"], root);
      assert.equal(dispatch.status, 0, dispatch.stderr);
      assert.equal(dispatch.stdout, "Write a hello-world function in Python.");

      assert.equal(
        lookupPromptIdByPromptText([root], "Write a hello-world function in Python."),
        "C01-P01",
      );

      const variant = runBash(PREPARE_SCRIPT, [runRel, "C01-P01", "--variant", "1"], root);
      assert.equal(variant.status, 0, variant.stderr);
      assert.equal(variant.stdout, "Write a hello-world function in JavaScript.");

      const ids = readdirSync(runDir).filter((name) => /^C\d{2}-P\d{2}$/.test(name));
      assert.deepEqual(ids.sort(), ["C01-P01", "C01-P02"]);
      assertLiveRoutingUnchanged(before);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("fails when prompt file is missing", () => {
    const { root } = createTempWorkspace();
    try {
      const result = runBash(
        PREPARE_SCRIPT,
        ["prompt-suites/output/out-nonexistent-run-00000000-000000", "C99-P99"],
        root,
      );
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Prompt file not found/);
    } finally {
      cleanupWorkspace(root);
    }
  });
});
