import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, it } from "node:test";
import { captureResponseJsonlWrite } from "../../hooks/capture-transcript-lib.mjs";
import { loadQuestionCaptureRecords } from "../../hooks/response-jsonl-format-lib.mjs";
import { cleanupWorkspace, createTempWorkspace } from "./helpers/fixture.mjs";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const HOOK_SCRIPT = join(REPO_ROOT, "hooks/capture-transcript.mjs");

function runHook(workspaceRoot, payload, { raw = false } = {}) {
  return spawnSync(process.execPath, [HOOK_SCRIPT], {
    input: raw ? payload : JSON.stringify(payload),
    cwd: REPO_ROOT,
    env: { ...process.env, CURSOR_PROJECT_DIR: workspaceRoot },
    encoding: "utf8",
  });
}

describe("captureResponseJsonlWrite", () => {
  it("refuses a missing path, a mask miss, and a missing file", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      assert.deepEqual(captureResponseJsonlWrite(null), { ok: false, reason: "missing file_path" });
      assert.deepEqual(captureResponseJsonlWrite(join(root, "README.md"), { workspaceRoots: [root] }), {
        ok: false,
        reason: "path does not match capture mask",
      });

      const missing = join(runDir, "C01-P01", "prompt.txt");
      const result = captureResponseJsonlWrite(missing, { workspaceRoots: [root] });
      assert.equal(result.ok, false);
      assert.match(result.reason, /file not found/);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("appends an afterFileEdit audit record for a live prompt.txt", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      const promptPath = join(runDir, "C01-P01", "prompt.txt");
      writeFileSync(promptPath, "Explain mutual NDAs briefly.", "utf8");

      const result = captureResponseJsonlWrite(promptPath, {
        workspaceRoots: [root],
        conversation_id: "eval-001",
        subagent_id: "sub-001",
        source: "afterFileEdit",
      });
      assert.equal(result.ok, true);
      assert.equal(result.id, "C01-P01");
      assert.match(result.manifest, /C01-P01\/capture\.json$/);

      const records = loadQuestionCaptureRecords(join(runDir, "C01-P01"), "C01-P01");
      const audit = records.find((row) => row.hook === "afterFileEdit");
      assert.equal(audit?.payload?.source, "afterFileEdit");
      assert.match(audit?.payload?.path, /C01-P01\/prompt\.txt$/);
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("capture-transcript.mjs", () => {
  it("appends when Write touches prompt.txt and stays quiet on unrelated paths", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      const promptPath = join(runDir, "C01-P01", "prompt.txt");
      writeFileSync(promptPath, "Explain mutual NDAs briefly.", "utf8");

      const hit = runHook(root, {
        workspace_roots: [root],
        file_path: promptPath,
        conversation_id: "eval-001",
        subagent_id: "sub-001",
      });
      assert.equal(hit.status, 0, hit.stderr);
      assert.match(hit.stderr, /appended .*afterFileEdit/);

      const miss = runHook(root, {
        workspace_roots: [root],
        file_path: join(root, "README.md"),
      });
      assert.equal(miss.status, 0, miss.stderr);
      assert.equal(miss.stderr.includes("appended"), false);

      const records = loadQuestionCaptureRecords(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(records.filter((row) => row.hook === "afterFileEdit").length, 1);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("exits 0 on invalid JSON and a missing file_path", () => {
    const { root } = createTempWorkspace();
    try {
      const invalid = runHook(root, "{", { raw: true });
      assert.equal(invalid.status, 0, invalid.stderr);
      assert.match(invalid.stderr, /invalid hook input/);

      const empty = runHook(root, { workspace_roots: [root] });
      assert.equal(empty.status, 0, empty.stderr);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("audits a legacy *.response.jsonl write", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      const legacyPath = join(runDir, "C01-P01.response.jsonl");
      mkdirSync(runDir, { recursive: true });
      writeFileSync(legacyPath, '{"hook":"afterAgentResponse"}\n', "utf8");

      const result = runHook(root, {
        workspace_roots: [root],
        file_path: legacyPath,
        conversation_id: "eval-001",
      });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stderr, /id=C01-P01/);
    } finally {
      cleanupWorkspace(root);
    }
  });
});
