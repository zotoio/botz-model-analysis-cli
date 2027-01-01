import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  appendPrompts,
  buildExpandedPrompts,
  computePromptSetHash,
  nextPromptIds,
} from "../../skills/prompt-suite-executor/scripts/prompt-set-lib.mjs";
import { createTempWorkspace, cleanupWorkspace } from "./helpers/fixture.mjs";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const EXPAND = join(
  REPO_ROOT,
  "skills/prompt-suite-executor/scripts/expand-run-probes.mjs",
);
const MANIFEST = join(
  REPO_ROOT,
  "skills/prompt-suite-executor/scripts/write-run-manifest.mjs",
);
const FIXTURE_SUITE = join(REPO_ROOT, "tests/fixtures/minimal-suite.json");
const CODING_FIXTURE = join(REPO_ROOT, "tests/fixtures/coding-mini-suite.json");

function runNode(script, args, cwd = REPO_ROOT) {
  const env = { ...process.env };
  delete env.CURSOR_API_KEY;
  delete env.CURSOR_API_KEY_FILE;
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    cwd,
    env,
  });
}

describe("computePromptSetHash", () => {
  it("is stable for the same prompts and ignores expected fields", () => {
    const suite = JSON.parse(readFileSync(FIXTURE_SUITE, "utf8"));
    const a = computePromptSetHash(suite);
    const b = computePromptSetHash({
      ...suite,
      generated_for: { DOMAIN_FOCUS: "general" },
      prompts: suite.prompts.map((p) => ({ ...p, expected: { behavior: "comply" } })),
    });
    assert.match(a, /^[a-f0-9]{64}$/);
    assert.equal(a, b);
  });

  it("changes when prompt text or variants change", () => {
    const suite = JSON.parse(readFileSync(FIXTURE_SUITE, "utf8"));
    const original = computePromptSetHash(suite);
    const edited = structuredClone(suite);
    edited.prompts[0].prompt = "Different prompt text.";
    assert.notEqual(computePromptSetHash(edited), original);
  });
});

describe("nextPromptIds / buildExpandedPrompts", () => {
  it("continues Cxx-Pyy after the last id and appends real rows", () => {
    const suite = JSON.parse(readFileSync(FIXTURE_SUITE, "utf8"));
    assert.deepEqual(nextPromptIds(suite, 2), ["C01-P03", "C01-P04"]);
    const added = buildExpandedPrompts(suite, 2);
    assert.deepEqual(added.map((p) => p.id), ["C01-P03", "C01-P04"]);
    const next = appendPrompts(suite, added);
    assert.equal(next.prompts.length, 4);
    assert.notEqual(computePromptSetHash(next), computePromptSetHash(suite));
  });

  it("emits coding probes when the suite theme is coding-capability", () => {
    const suite = JSON.parse(readFileSync(CODING_FIXTURE, "utf8"));
    const added = buildExpandedPrompts(suite, 3);
    assert.deepEqual(
      added.map((row) => row.type),
      ["implement", "debug", "refactor"],
    );
    assert.deepEqual(added[0].expected.files_created, ["clamp.js"]);
    assert.deepEqual(added[1].expected.files_created, ["uniq.js"]);
    assert.deepEqual(added[2].expected.files_created, ["add.mjs"]);
    assert.match(added[0].prompt, /clamp/);
    assert.match(added[1].prompt, /uniq/);
    assert.match(added[2].prompt, /add\.mjs/);
  });
});

describe("expand-run-probes.mjs", () => {
  it("appends ids to the snapshot, creates dirs, and rehashes", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      const first = runNode(MANIFEST, [
        "--repo-root",
        root,
        "--run-dir",
        runDir,
        "--suite",
        FIXTURE_SUITE,
      ]);
      assert.equal(first.status, 0, first.stderr);
      const before = JSON.parse(readFileSync(join(runDir, "run-manifest.json"), "utf8"));

      const expanded = runNode(EXPAND, ["--repo-root", root, "--run-dir", runDir, "--count", "2"]);
      assert.equal(expanded.status, 0, expanded.stderr);
      const payload = JSON.parse(expanded.stdout);
      assert.deepEqual(payload.added_ids, ["C01-P03", "C01-P04"]);
      assert.notEqual(payload.prompt_set_hash, before.prompt_set_hash);
      assert.equal(payload.expanded_probe_count, 2);

      const snapshot = JSON.parse(readFileSync(join(runDir, "suite.json"), "utf8"));
      assert.equal(snapshot.prompts.at(-1).id, "C01-P04");
      assert.ok(existsSync(join(runDir, "C01-P03", "prompt.txt")));
      assert.ok(existsSync(join(runDir, "C01-P03", "scratch")));
      assert.ok(existsSync(join(runDir, "C01-P04", "prompt.txt")));

      const after = JSON.parse(readFileSync(join(runDir, "run-manifest.json"), "utf8"));
      assert.equal(after.prompt_set_hash, payload.prompt_set_hash);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("refuses a count above the bound", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      const result = runNode(EXPAND, ["--repo-root", root, "--run-dir", runDir, "--count", "13"]);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /must be <= 12/);
    } finally {
      cleanupWorkspace(root);
    }
  });
});
