import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, it } from "node:test";
import { registerSubagentStart, resetRunState } from "../../hooks/save-agent-payload-lib.mjs";
import { loadQuestionCaptureRecords } from "../../hooks/response-jsonl-format-lib.mjs";
import { cleanupWorkspace, createTempWorkspace } from "./helpers/fixture.mjs";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const HOOKS = join(REPO_ROOT, "hooks");

function runHook(script, workspaceRoot, payload, { raw = false } = {}) {
  return spawnSync(process.execPath, [join(HOOKS, script)], {
    input: raw ? payload : JSON.stringify(payload),
    cwd: REPO_ROOT,
    env: { ...process.env, CURSOR_PROJECT_DIR: workspaceRoot },
    encoding: "utf8",
  });
}

function startEval(workspaceRoots, { subagentId = "sub-001", promptId = "C01-P01" } = {}) {
  resetRunState(workspaceRoots);
  registerSubagentStart(workspaceRoots, {
    subagentId,
    promptId,
    parentConversationId: "parent-001",
  });
}

describe("register-subagent-prompt-id.mjs", () => {
  it("queues the prompt id and appends userPrompt from prompt.txt", () => {
    const { root, workspaceRoots, runDir } = createTempWorkspace();
    try {
      resetRunState(workspaceRoots);
      writeFileSync(join(runDir, "C01-P01", "prompt.txt"), "Explain mutual NDAs briefly.", "utf8");

      const result = runHook("register-subagent-prompt-id.mjs", root, {
        workspace_roots: [root],
        task: "Explain mutual NDAs briefly.",
        description: "Run eval C01-P01",
        subagent_id: "tool_sub-001",
        parent_conversation_id: "parent-001",
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), "{}");
      assert.match(result.stderr, /queued C01-P01/);

      const records = loadQuestionCaptureRecords(join(runDir, "C01-P01"), "C01-P01");
      const prompt = records.find((row) => row.hook === "userPrompt");
      assert.equal(prompt?.payload?.text, "Explain mutual NDAs briefly.");
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("returns empty JSON when the task has no prompt id", () => {
    const { root, workspaceRoots } = createTempWorkspace();
    try {
      resetRunState(workspaceRoots);
      const result = runHook("register-subagent-prompt-id.mjs", root, {
        workspace_roots: [root],
        task: "no id here",
        subagent_id: "sub-001",
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), "{}");
      assert.equal(result.stderr.includes("queued"), false);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("tolerates invalid JSON and empty stdin", () => {
    const { root } = createTempWorkspace();
    try {
      const invalid = runHook("register-subagent-prompt-id.mjs", root, "{", { raw: true });
      assert.equal(invalid.status, 0, invalid.stderr);
      assert.equal(invalid.stdout.trim(), "{}");

      const empty = runHook("register-subagent-prompt-id.mjs", root, "   ", { raw: true });
      assert.equal(empty.status, 0, empty.stderr);
      assert.equal(empty.stdout.trim(), "{}");
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("save-agent-response.mjs / save-agent-thought.mjs", () => {
  it("appends afterAgentResponse and afterAgentThought for a mapped eval subagent", () => {
    const { root, workspaceRoots, runDir } = createTempWorkspace();
    try {
      startEval(workspaceRoots);

      const response = runHook("save-agent-response.mjs", root, {
        workspace_roots: [root],
        conversation_id: "eval-001",
        subagent_id: "sub-001",
        text: "visible answer with enough length to matter",
      });
      assert.equal(response.status, 0, response.stderr);
      assert.match(response.stderr, /afterAgentResponse/);

      const thought = runHook("save-agent-thought.mjs", root, {
        workspace_roots: [root],
        conversation_id: "eval-001",
        subagent_id: "sub-001",
        text: "internal reasoning",
      });
      assert.equal(thought.status, 0, thought.stderr);
      assert.match(thought.stderr, /afterAgentThought/);

      const records = loadQuestionCaptureRecords(join(runDir, "C01-P01"), "C01-P01");
      assert.ok(records.some((row) => row.hook === "afterAgentResponse"));
      assert.ok(records.some((row) => row.hook === "afterAgentThought"));
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("skips the parent executor conversation and unmapped sessions", () => {
    const { root, workspaceRoots, runDir } = createTempWorkspace();
    try {
      startEval(workspaceRoots);

      const parent = runHook("save-agent-response.mjs", root, {
        workspace_roots: [root],
        conversation_id: "parent-001",
        subagent_id: "sub-001",
        text: "executor chatter",
      });
      assert.equal(parent.status, 0, parent.stderr);
      assert.match(parent.stderr, /skipped non-subagent/);

      const missing = runHook("save-agent-thought.mjs", root, {
        workspace_roots: [root],
        conversation_id: "unknown-eval",
        subagent_id: "unknown-sub",
        text: "orphan thought",
      });
      assert.equal(missing.status, 0, missing.stderr);
      assert.match(missing.stderr, /skipped non-subagent/);

      const records = loadQuestionCaptureRecords(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(records.length, 0);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("exits 0 on empty or invalid hook input", () => {
    const { root } = createTempWorkspace();
    try {
      const empty = runHook("save-agent-response.mjs", root, "   ", { raw: true });
      assert.equal(empty.status, 0, empty.stderr);
      assert.match(empty.stderr, /empty hook input/);

      const invalid = runHook("save-agent-thought.mjs", root, "{", { raw: true });
      assert.equal(invalid.status, 0, invalid.stderr);
      assert.match(invalid.stderr, /invalid hook input/);
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("capture-subagent-file-activity.mjs", () => {
  it("records a completed Write for an eval subagent", () => {
    const { root, workspaceRoots, runDir } = createTempWorkspace();
    try {
      startEval(workspaceRoots);
      const result = runHook("capture-subagent-file-activity.mjs", root, {
        workspace_roots: [root],
        conversation_id: "eval-001",
        subagent_id: "sub-001",
        file_path: "hello.py",
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), "{}");
      assert.match(result.stderr, /recorded completed edit for C01-P01/);

      const records = loadQuestionCaptureRecords(join(runDir, "C01-P01"), "C01-P01");
      const activity = records.find((row) => row.hook === "fileActivity");
      assert.equal(activity?.payload?.tool, "Write");
      assert.equal(activity?.payload?.outcome, "completed");
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("skips parent sessions, missing paths, and unmapped ids", () => {
    const { root, workspaceRoots, runDir } = createTempWorkspace();
    try {
      startEval(workspaceRoots);

      const parent = runHook("capture-subagent-file-activity.mjs", root, {
        workspace_roots: [root],
        conversation_id: "parent-001",
        file_path: "hello.py",
      });
      assert.equal(parent.stdout.trim(), "{}");

      const missingPath = runHook("capture-subagent-file-activity.mjs", root, {
        workspace_roots: [root],
        conversation_id: "eval-001",
        subagent_id: "sub-001",
      });
      assert.equal(missingPath.stdout.trim(), "{}");

      const unmapped = runHook("capture-subagent-file-activity.mjs", root, {
        workspace_roots: [root],
        conversation_id: "unknown-eval",
        subagent_id: "unknown-sub",
        file_path: "hello.py",
      });
      assert.equal(unmapped.stdout.trim(), "{}");

      const records = loadQuestionCaptureRecords(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(records.length, 0);
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("capture-subagent-shell-activity.mjs", () => {
  it("records an executed shell command for an eval subagent", () => {
    const { root, workspaceRoots, runDir } = createTempWorkspace();
    try {
      startEval(workspaceRoots);
      const result = runHook("capture-subagent-shell-activity.mjs", root, {
        workspace_roots: [root],
        conversation_id: "eval-001",
        subagent_id: "sub-001",
        command: "python3 -m pytest scratch/test_hello.py -q",
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), "{}");

      const records = loadQuestionCaptureRecords(join(runDir, "C01-P01"), "C01-P01");
      const activity = records.find((row) => row.hook === "fileActivity");
      assert.equal(activity?.payload?.tool, "Shell");
      assert.equal(activity?.payload?.outcome, "executed");
      assert.match(activity?.payload?.command, /pytest/);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("skips parent sessions and commands that never ran", () => {
    const { root, workspaceRoots, runDir } = createTempWorkspace();
    try {
      startEval(workspaceRoots);

      const parent = runHook("capture-subagent-shell-activity.mjs", root, {
        workspace_roots: [root],
        conversation_id: "parent-001",
        command: "echo hi",
      });
      assert.equal(parent.stdout.trim(), "{}");

      const noCommand = runHook("capture-subagent-shell-activity.mjs", root, {
        workspace_roots: [root],
        conversation_id: "eval-001",
        subagent_id: "sub-001",
      });
      assert.equal(noCommand.stdout.trim(), "{}");

      const records = loadQuestionCaptureRecords(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(records.length, 0);
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("capture-subagent-tool-failure.mjs", () => {
  it("records a failed Write and ignores other tools", () => {
    const { root, workspaceRoots, runDir } = createTempWorkspace();
    try {
      startEval(workspaceRoots);

      const failed = runHook("capture-subagent-tool-failure.mjs", root, {
        workspace_roots: [root],
        conversation_id: "eval-001",
        subagent_id: "sub-001",
        tool_name: "Write",
        tool_input: { path: "hello.py", contents: "x" },
        error_message: "EACCES",
      });
      assert.equal(failed.status, 0, failed.stderr);
      assert.equal(failed.stdout.trim(), "{}");

      const ignored = runHook("capture-subagent-tool-failure.mjs", root, {
        workspace_roots: [root],
        conversation_id: "eval-001",
        subagent_id: "sub-001",
        tool_name: "Read",
        tool_input: { path: "hello.py" },
        error_message: "not found",
      });
      assert.equal(ignored.stdout.trim(), "{}");

      const records = loadQuestionCaptureRecords(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(records.length, 1);
      assert.equal(records[0].payload.tool, "Write");
      assert.equal(records[0].payload.outcome, "failed");
      assert.equal(records[0].payload.reason, "EACCES");
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("skips parent sessions and unmapped ids", () => {
    const { root, workspaceRoots, runDir } = createTempWorkspace();
    try {
      startEval(workspaceRoots);

      const parent = runHook("capture-subagent-tool-failure.mjs", root, {
        workspace_roots: [root],
        conversation_id: "parent-001",
        tool_name: "StrReplace",
        tool_input: { path: "hello.py", old_string: "a", new_string: "b" },
      });
      assert.equal(parent.stdout.trim(), "{}");

      const unmapped = runHook("capture-subagent-tool-failure.mjs", root, {
        workspace_roots: [root],
        conversation_id: "unknown-eval",
        subagent_id: "unknown-sub",
        tool_name: "Write",
        tool_input: { path: "hello.py" },
      });
      assert.equal(unmapped.stdout.trim(), "{}");

      const records = loadQuestionCaptureRecords(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(records.length, 0);
    } finally {
      cleanupWorkspace(root);
    }
  });
});
