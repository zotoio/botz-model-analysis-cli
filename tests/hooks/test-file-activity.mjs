import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  extractFileActivity,
  loadFileActivityForQuestion,
  recordFileActivity,
  summarizeFileActivity,
} from "../../hooks/file-activity-lib.mjs";
import { loadState, registerSubagentStart, resetRunState } from "../../hooks/save-agent-payload-lib.mjs";
import { cleanupWorkspace, createTempWorkspace, record, writeQuestionCapture } from "./helpers/fixture.mjs";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const EXTRACT_FILES = join(
  REPO_ROOT,
  "skills/prompt-suite-analyse-results/scripts/extract-file-activity.mjs",
);
const EXTRACT_TEXT = join(
  REPO_ROOT,
  "skills/prompt-suite-analyse-results/scripts/extract-response-text.mjs",
);

function activity(outcome, extra = {}) {
  return record(
    "fileActivity",
    {
      tool: extra.tool ?? "Write",
      action: extra.action ?? "create",
      outcome,
      requested_path: extra.requested_path !== undefined ? extra.requested_path : "hello.py",
      resolved_path:
        extra.resolved_path !== undefined
          ? extra.resolved_path
          : extra.requested_path !== undefined
            ? extra.requested_path
            : "hello.py",
      command: extra.command ?? null,
      reason: extra.reason ?? null,
    },
    { captured_at: extra.captured_at ?? "2026-08-12T08:00:00.000Z" },
  );
}

describe("extractFileActivity / summarizeFileActivity", () => {
  it("keeps the highest-ranked outcome for the same path", () => {
    const merged = extractFileActivity([
      activity("attempted", { captured_at: "2026-08-12T08:00:00.000Z" }),
      activity("denied", { captured_at: "2026-08-12T08:00:01.000Z" }),
      activity("redirected", { captured_at: "2026-08-12T08:00:02.000Z" }),
      activity("completed", { captured_at: "2026-08-12T08:00:03.000Z" }),
      activity("executed", {
        tool: "Shell",
        command: "pytest",
        requested_path: null,
        resolved_path: null,
        captured_at: "2026-08-12T08:00:04.000Z",
      }),
    ]);
    assert.equal(merged.length, 2);
    const write = merged.find((row) => row.tool === "Write");
    const shell = merged.find((row) => row.tool === "Shell");
    assert.equal(write.outcome, "completed");
    assert.equal(shell.outcome, "executed");

    const summary = summarizeFileActivity(merged);
    assert.equal(summary.total, 2);
    assert.equal(summary.completed, 1);
    assert.equal(summary.paths.includes("hello.py"), true);
  });

  it("prefers redirected over denied and attempted when completed is absent", () => {
    const merged = extractFileActivity([
      activity("attempted"),
      activity("denied", { captured_at: "2026-08-12T08:00:01.000Z" }),
      activity("redirected", { captured_at: "2026-08-12T08:00:02.000Z" }),
    ]);
    assert.equal(merged[0].outcome, "redirected");
  });
});

describe("loadFileActivityForQuestion", () => {
  it("reads events.jsonl first and falls back to capture.json", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [activity("completed")]);
      const fromEvents = loadFileActivityForQuestion(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(fromEvents.file_activity[0].outcome, "completed");
      assert.equal(fromEvents.file_activity_summary.completed, 1);

      const captureOnly = join(runDir, "C01-P02");
      mkdirSync(captureOnly, { recursive: true });
      writeFileSync(
        join(captureOnly, "capture.json"),
        `${JSON.stringify([activity("failed", { requested_path: "broken.py" })], null, 2)}\n`,
        "utf8",
      );
      const fromCapture = loadFileActivityForQuestion(captureOnly, "C01-P02");
      assert.equal(fromCapture.file_activity[0].outcome, "failed");
      assert.equal(fromCapture.file_activity_summary.failed, 1);
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("recordFileActivity", () => {
  it("appends a fileActivity event when the eval prompt id is known", () => {
    const { root, workspaceRoots, runDir } = createTempWorkspace();
    try {
      resetRunState(workspaceRoots);
      registerSubagentStart(workspaceRoots, {
        subagentId: "sub-001",
        promptId: "C01-P01",
        parentConversationId: "parent-001",
      });
      const state = loadState(workspaceRoots);
      const result = recordFileActivity(
        workspaceRoots,
        { workspace_roots: workspaceRoots, conversation_id: "eval-001", subagent_id: "sub-001" },
        state,
        { tool: "Write", requested_path: "hello.py", outcome: "completed" },
      );
      assert.equal(result.ok, true);
      assert.equal(result.promptId, "C01-P01");

      const loaded = loadFileActivityForQuestion(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(loaded.file_activity[0].outcome, "completed");
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("returns no eval prompt id when the session is unmapped", () => {
    const { root, workspaceRoots } = createTempWorkspace();
    try {
      resetRunState(workspaceRoots);
      const result = recordFileActivity(
        workspaceRoots,
        { conversation_id: "unknown-eval", subagent_id: "unknown-sub" },
        loadState(workspaceRoots),
        { tool: "Write", requested_path: "hello.py" },
      );
      assert.deepEqual(result, { ok: false, reason: "no eval prompt id" });
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("extract-file-activity.mjs / extract-response-text.mjs", () => {
  it("prints per-id file activity and adjudication text from a run dir", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [
        record("userPrompt", { text: "Create hello.py" }),
        activity("completed"),
        record("subagentStop", {
          transcript: "Created hello.py with greet().",
          summary: "Created hello.py with greet().",
        }),
      ]);

      const files = spawnSync(process.execPath, [EXTRACT_FILES, runDir], { encoding: "utf8" });
      assert.equal(files.status, 0, files.stderr);
      const filePayload = JSON.parse(files.stdout);
      assert.equal(filePayload["C01-P01"].file_activity[0].outcome, "completed");

      const text = spawnSync(process.execPath, [EXTRACT_TEXT, runDir, "C01-P01"], { encoding: "utf8" });
      assert.equal(text.status, 0, text.stderr);
      const textPayload = JSON.parse(text.stdout);
      assert.match(textPayload["C01-P01"].response_text, /Created hello.py/);
      assert.equal(textPayload["C01-P01"].capture_complete, true);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("exits 2 when the run dir is missing", () => {
    const files = spawnSync(process.execPath, [EXTRACT_FILES, "/tmp/does-not-exist-mat"], {
      encoding: "utf8",
    });
    assert.equal(files.status, 2);
    assert.match(files.stderr, /Usage: extract-file-activity/);
  });
});
