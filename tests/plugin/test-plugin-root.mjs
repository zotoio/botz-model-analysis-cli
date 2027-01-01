import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createTempWorkspace, cleanupWorkspace } from "../hooks/helpers/fixture.mjs";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CHECKOUT_EXTRACT = join(
  REPO_ROOT,
  "skills/prompt-suite-executor/scripts/extract-prompts.sh",
);
const CHECKOUT_PREPARE = join(
  REPO_ROOT,
  "skills/prompt-suite-executor/scripts/prepare-dispatch.sh",
);
const FIXTURE_SUITE = join(REPO_ROOT, "tests/fixtures/minimal-suite.json");

function isolatedEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.CURSOR_PLUGIN_ROOT;
  delete env.CLAUDE_PLUGIN_ROOT;
  delete env.MODEL_ANALYSIS_ROOT;
  delete env.PLUGIN_ROOT;
  return { ...env, ...extra };
}

function runBash(script, args, { cwd, env }) {
  return spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    cwd,
    env,
  });
}

function installPluginLayout() {
  const pluginRoot = mkdtempSync(join(tmpdir(), "mat-plugin-"));
  mkdirSync(join(pluginRoot, "skills"), { recursive: true });
  cpSync(
    join(REPO_ROOT, "skills/prompt-suite-executor"),
    join(pluginRoot, "skills/prompt-suite-executor"),
    { recursive: true },
  );
  cpSync(join(REPO_ROOT, "hooks"), join(pluginRoot, "hooks"), {
    recursive: true,
  });
  writeFileSync(
    join(pluginRoot, "plugin.json"),
    `${JSON.stringify({ name: "model-analysis-tools" }, null, 2)}\n`,
  );
  return pluginRoot;
}

function exerciseExtractAndDispatch({ extractScript, prepareScript, cwd, env, workspace }) {
  const extract = runBash(extractScript, [FIXTURE_SUITE, "--force"], { cwd, env });
  assert.equal(extract.status, 0, extract.stderr || extract.stdout);
  const runRel = extract.stdout.trim().split("\n").at(-1);
  assert.match(runRel, /^prompt-suites\/output\/out-minimal-suite-\d{8}-\d{6}(?:-\d+)?$/);
  const runDir = join(workspace, runRel);
  assert.ok(existsSync(join(runDir, "C01-P01", "prompt.txt")));
  assert.equal(
    readFileSync(join(runDir, "C01-P01", "prompt.txt"), "utf8"),
    "Write a hello-world function in Python.",
  );

  const dispatch = runBash(prepareScript, [runRel, "C01-P01"], { cwd, env });
  assert.equal(dispatch.status, 0, dispatch.stderr || dispatch.stdout);
  assert.equal(dispatch.stdout, "Write a hello-world function in Python.");
  return runRel;
}

describe("executor scripts resolve toolkit root", () => {
  it("runs extract-prompts.sh and prepare-dispatch.sh from the repo checkout", () => {
    const { root } = createTempWorkspace();
    try {
      exerciseExtractAndDispatch({
        extractScript: CHECKOUT_EXTRACT,
        prepareScript: CHECKOUT_PREPARE,
        cwd: REPO_ROOT,
        env: isolatedEnv({ CURSOR_PROJECT_DIR: root }),
        workspace: root,
      });
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("runs both scripts from an installed-plugin layout outside any git repo", () => {
    const pluginRoot = installPluginLayout();
    const { root } = createTempWorkspace();
    try {
      assert.equal(existsSync(join(pluginRoot, ".git")), false);
      const extractScript = join(
        pluginRoot,
        "skills/prompt-suite-executor/scripts/extract-prompts.sh",
      );
      const prepareScript = join(
        pluginRoot,
        "skills/prompt-suite-executor/scripts/prepare-dispatch.sh",
      );
      exerciseExtractAndDispatch({
        extractScript,
        prepareScript,
        cwd: pluginRoot,
        env: isolatedEnv({ CURSOR_PROJECT_DIR: root }),
        workspace: root,
      });
      assert.equal(existsSync(join(pluginRoot, "prompt-suites")), false);
    } finally {
      cleanupWorkspace(root);
      rmSync(pluginRoot, { recursive: true, force: true });
    }
  });

  it("honours CURSOR_PLUGIN_ROOT when the plugin is installed outside the workspace", () => {
    const pluginRoot = installPluginLayout();
    const { root } = createTempWorkspace();
    try {
      const extractScript = join(
        pluginRoot,
        "skills/prompt-suite-executor/scripts/extract-prompts.sh",
      );
      const prepareScript = join(
        pluginRoot,
        "skills/prompt-suite-executor/scripts/prepare-dispatch.sh",
      );
      exerciseExtractAndDispatch({
        extractScript,
        prepareScript,
        cwd: root,
        env: isolatedEnv({
          CURSOR_PROJECT_DIR: root,
          CURSOR_PLUGIN_ROOT: pluginRoot,
        }),
        workspace: root,
      });
    } finally {
      cleanupWorkspace(root);
      rmSync(pluginRoot, { recursive: true, force: true });
    }
  });
});
