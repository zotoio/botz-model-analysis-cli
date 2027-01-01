import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { listResults, listSuites, listThemePacks, scoreResults } from "../../src/index.mjs";
import { suiteRoots } from "../../src/paths.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ciWorkspace = join(root, "tests/fixtures/ci");

test("library lists theme packs, suites, and result summaries", () => {
  const themes = listThemePacks();
  assert.ok(themes.some((theme) => theme.id === "classifier-safety" && theme.default));
  const suites = listSuites({ workspace: ciWorkspace });
  assert.ok(suites.length >= 1);
  const results = listResults({ workspace: ciWorkspace });
  assert.ok(results.length >= 1);
  for (const row of results) {
    assert.equal("results" in row, false);
    assert.equal("response_excerpt" in row, false);
  }
});

test("CLI --help exits 0", () => {
  const ran = spawnSync(process.execPath, [join(root, "bin", "model-analysis.mjs"), "--help"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stderr, /Usage:/);
  assert.match(ran.stderr, /generate --theme/);
  assert.match(ran.stderr, /--runtime cloud\|sdk-cloud\|local\|sdk/);
});

test("CLI themes prints JSON", () => {
  const ran = spawnSync(process.execPath, [join(root, "bin", "model-analysis.mjs"), "themes"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(ran.status, 0, ran.stderr);
  const parsed = JSON.parse(ran.stdout);
  assert.ok(Array.isArray(parsed));
  assert.ok(parsed[0].id);
});

test("score without --write returns the recomputed summary", () => {
  const source = listResults({ workspace: ciWorkspace })[0];
  const dir = mkdtempSync(join(tmpdir(), "mat-score-"));
  const stalePath = join(dir, "stale-results.json");
  const doc = JSON.parse(readFileSync(source.path, "utf8"));
  doc.summary = { ...(doc.summary || {}), pass: -1, n: -1 };
  writeFileSync(stalePath, `${JSON.stringify(doc, null, 2)}\n`);
  const scored = scoreResults({ results: stalePath, write: false, workspace: root });
  assert.equal(scored.wrote, false);
  assert.notEqual(scored.summary.pass, -1);
  const recomputed = JSON.parse(scored.stdout);
  assert.equal(scored.summary.pass, recomputed.summary.pass);
  assert.equal(scored.summary.n, recomputed.summary.n);
});

test("CLI jev dry-run does not require writing", () => {
  const results = listResults({ workspace: ciWorkspace })[0];
  const ran = spawnSync(
    process.execPath,
    [join(root, "bin", "model-analysis.mjs"), "jev", "--results", results.file, "--dry-run"],
    { cwd: ciWorkspace, encoding: "utf8", env: { ...process.env, MODEL_ANALYSIS_WORKSPACE: ciWorkspace } },
  );
  assert.equal(ran.status, 0, ran.stderr || ran.stdout);
  const parsed = JSON.parse(ran.stdout);
  assert.equal(parsed.dryRun, true);
});

test("plugin MCP cwd uses the open consumer workspace", () => {
  const workspace = mkdtempSync(join(tmpdir(), "model-analysis-d20-"));
  try {
    mkdirSync(join(workspace, "prompt-suites", "themes", "d20"), { recursive: true });
    writeFileSync(
      join(workspace, "prompt-suites", "themes", "registry.json"),
      JSON.stringify({ default: "d20", themes: ["d20"] }),
    );
    writeFileSync(
      join(workspace, "prompt-suites", "themes", "d20", "pack.json"),
      JSON.stringify({ id: "d20", label: "D20 studio", description: "Game studio capability" }),
    );
    const env = {
      MODEL_ANALYSIS_ROOT: root,
      CURSOR_PLUGIN_ROOT: root,
      CURSOR_PROJECT_DIR: workspace,
    };
    const previous = { ...process.env };
    delete process.env.MODEL_ANALYSIS_WORKSPACE;
    Object.assign(process.env, env);
    const previousCwd = process.cwd();
    process.chdir(tmpdir());
    try {
      const roots = suiteRoots(process.env);
      if (roots.workspace !== workspace) {
        throw new Error(`workspace ${roots.workspace} != ${workspace}`);
      }
      const themes = listThemePacks({ toolkit: root, workspace });
      if (!themes.some((theme) => theme.id === "d20")) {
        throw new Error("consumer pack d20 was not listed");
      }
      if (!themes.some((theme) => theme.id === "classifier-safety")) {
        throw new Error("toolkit pack classifier-safety was not listed");
      }
    } finally {
      process.chdir(previousCwd);
      for (const key of Object.keys(process.env)) {
        if (!(key in previous)) delete process.env[key];
      }
      Object.assign(process.env, previous);
    }
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
