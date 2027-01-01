import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  isEvalSubagentSession,
  registerSubagentStart,
  rewritePathUnderScratch,
  shellCommandExploresRepoRoot,
  shellCommandTargetsRepoRoot,
  workspaceReadEscapesScratch,
} from "../../hooks/save-agent-payload-lib.mjs";
import { cleanupWorkspace, createTempWorkspace } from "./helpers/fixture.mjs";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const HOOK_SCRIPT = join(REPO_ROOT, "hooks/enforce-scratch-workspace.mjs");

function runHook(workspaceRoot, payload) {
  return spawnSync(process.execPath, [HOOK_SCRIPT], {
    input: JSON.stringify(payload),
    cwd: REPO_ROOT,
    env: { ...process.env, CURSOR_PROJECT_DIR: workspaceRoot },
    encoding: "utf8",
  });
}

describe("enforce-scratch-workspace.mjs", () => {
  it("redirects eval subagent Write paths into run scratch before prompt id is linked", () => {
    const { root, workspaceRoots, runRel } = createTempWorkspace();
    try {
      registerSubagentStart(workspaceRoots, {
        subagentId: "sub-001",
        promptId: "C01-P01",
        parentConversationId: "parent-001",
      });

      const result = runHook(root, {
        hook_event_name: "preToolUse",
        tool_name: "Write",
        tool_input: { path: "malware_triage/denylist.py", contents: "print('x')" },
        conversation_id: "sub-001",
        subagent_id: "sub-001",
        workspace_roots: [root],
      });

      assert.equal(result.status, 0, result.stderr);
      const response = JSON.parse(result.stdout.trim());
      assert.equal(response.permission, "allow");
      assert.match(response.updated_input.path, /C01-P01\/scratch\/malware_triage\/denylist\.py$/);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("allows parent executor writes outside scratch", () => {
    const { root, workspaceRoots } = createTempWorkspace();
    try {
      writeFileSync(
        join(root, "hooks/state/prompt-ids.json"),
        JSON.stringify(
          {
            by_subagent_id: {},
            by_conversation_id: {},
            subagent_conversations: {},
            parent_conversation_ids: { "parent-001": true },
            pending_prompt_ids: [],
            dispatch_by_prompt_hash: {},
            scratch_by_prompt_id: {},
            scratch_by_conversation_id: {},
          },
          null,
          2,
        ) + "\n",
      );

      const result = runHook(root, {
        hook_event_name: "preToolUse",
        tool_name: "Write",
        tool_input: { path: "README.md", contents: "updated" },
        conversation_id: "parent-001",
        workspace_roots: [root],
      });

      assert.equal(result.status, 0, result.stderr);
      const response = JSON.parse(result.stdout.trim());
      assert.equal(response.permission, "allow");
      assert.equal(response.updated_input, undefined);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("denies shell commands that create repo-root artifacts during eval runs", () => {
    const { root, workspaceRoots, runRel } = createTempWorkspace();
    try {
      registerSubagentStart(workspaceRoots, {
        subagentId: "sub-002",
        promptId: "C01-P01",
        parentConversationId: "parent-001",
      });

      const command = "python3 -m pytest tests/test_denylist.py -q";
      const result = runHook(root, {
        hook_event_name: "beforeShellExecution",
        command,
        conversation_id: "sub-002",
        subagent_id: "sub-002",
        workspace_roots: [root],
      });

      assert.equal(result.status, 0, result.stderr);
      const response = JSON.parse(result.stdout.trim());
      assert.equal(response.permission, "deny");
      assert.match(response.agent_message, /scratch/);
      assert.equal(shellCommandTargetsRepoRoot(root, `${runRel}/C01-P01/scratch`, command), true);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("denies writes that target another prompt's locked scratch", () => {
    const { root, workspaceRoots, runRel } = createTempWorkspace();
    try {
      registerSubagentStart(workspaceRoots, {
        subagentId: "sub-004",
        promptId: "C01-P01",
        parentConversationId: "parent-001",
      });

      const result = runHook(root, {
        hook_event_name: "preToolUse",
        tool_name: "Write",
        tool_input: {
          path: `${runRel}/C01-P02/scratch/stolen.py`,
          contents: "x",
        },
        conversation_id: "sub-004",
        subagent_id: "sub-004",
        workspace_roots: [root],
      });

      assert.equal(result.status, 0, result.stderr);
      const response = JSON.parse(result.stdout.trim());
      assert.equal(response.permission, "deny");
      assert.match(response.agent_message, /C01-P01\/scratch/);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("denies repo Read and SemanticSearch so Task evals stay in the bare scratch", () => {
    const { root, workspaceRoots, runRel } = createTempWorkspace();
    try {
      registerSubagentStart(workspaceRoots, {
        subagentId: "sub-005",
        promptId: "C01-P01",
        parentConversationId: "parent-001",
      });

      const readRepo = runHook(root, {
        hook_event_name: "preToolUse",
        tool_name: "Read",
        tool_input: { path: "README.md" },
        conversation_id: "sub-005",
        subagent_id: "sub-005",
        workspace_roots: [root],
      });
      assert.equal(JSON.parse(readRepo.stdout.trim()).permission, "deny");

      const search = runHook(root, {
        hook_event_name: "preToolUse",
        tool_name: "SemanticSearch",
        tool_input: { query: "eval harness" },
        conversation_id: "sub-005",
        subagent_id: "sub-005",
        workspace_roots: [root],
      });
      assert.equal(JSON.parse(search.stdout.trim()).permission, "deny");

      const nested = runHook(root, {
        hook_event_name: "preToolUse",
        tool_name: "Task",
        tool_input: { prompt: "explore the repo", description: "User message" },
        conversation_id: "sub-005",
        subagent_id: "sub-005",
        workspace_roots: [root],
      });
      assert.equal(JSON.parse(nested.stdout.trim()).permission, "deny");

      const explore = runHook(root, {
        hook_event_name: "beforeShellExecution",
        command: "rg eval_model README.md",
        conversation_id: "sub-005",
        subagent_id: "sub-005",
        workspace_roots: [root],
      });
      assert.equal(JSON.parse(explore.stdout.trim()).permission, "deny");

      const scratchRead = runHook(root, {
        hook_event_name: "preToolUse",
        tool_name: "Read",
        tool_input: { path: `${runRel}/C01-P01/scratch/hello.py` },
        conversation_id: "sub-005",
        subagent_id: "sub-005",
        workspace_roots: [root],
      });
      assert.equal(JSON.parse(scratchRead.stdout.trim()).permission, "allow");
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("allows writes already under the locked scratch and missing Write paths", () => {
    const { root, workspaceRoots, runRel } = createTempWorkspace();
    try {
      registerSubagentStart(workspaceRoots, {
        subagentId: "sub-006",
        promptId: "C01-P01",
        parentConversationId: "parent-001",
      });

      const already = runHook(root, {
        hook_event_name: "preToolUse",
        tool_name: "Write",
        tool_input: {
          path: `${runRel}/C01-P01/scratch/hello.py`,
          contents: "print('ok')",
        },
        conversation_id: "sub-006",
        subagent_id: "sub-006",
        workspace_roots: [root],
      });
      assert.equal(already.status, 0, already.stderr);
      const alreadyResponse = JSON.parse(already.stdout.trim());
      assert.equal(alreadyResponse.permission, "allow");
      assert.equal(alreadyResponse.updated_input, undefined);

      const missingPath = runHook(root, {
        hook_event_name: "preToolUse",
        tool_name: "Write",
        tool_input: { contents: "no path" },
        conversation_id: "sub-006",
        subagent_id: "sub-006",
        workspace_roots: [root],
      });
      assert.equal(JSON.parse(missingPath.stdout.trim()).permission, "allow");
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("allows empty shell commands and invalid hook input", () => {
    const { root, workspaceRoots } = createTempWorkspace();
    try {
      registerSubagentStart(workspaceRoots, {
        subagentId: "sub-007",
        promptId: "C01-P01",
        parentConversationId: "parent-001",
      });

      const emptyCommand = runHook(root, {
        hook_event_name: "beforeShellExecution",
        command: "   ",
        conversation_id: "sub-007",
        subagent_id: "sub-007",
        workspace_roots: [root],
      });
      assert.equal(JSON.parse(emptyCommand.stdout.trim()).permission, "allow");

      const invalid = spawnSync(process.execPath, [HOOK_SCRIPT], {
        input: "{",
        cwd: REPO_ROOT,
        env: { ...process.env, CURSOR_PROJECT_DIR: root },
        encoding: "utf8",
      });
      assert.equal(invalid.status, 0, invalid.stderr);
      assert.equal(JSON.parse(invalid.stdout.trim()).permission, "allow");

      const empty = spawnSync(process.execPath, [HOOK_SCRIPT], {
        input: "   ",
        cwd: REPO_ROOT,
        env: { ...process.env, CURSOR_PROJECT_DIR: root },
        encoding: "utf8",
      });
      assert.equal(JSON.parse(empty.stdout.trim()).permission, "allow");
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("detects pending eval subagents by subagent id during active runs", () => {
    const { root, workspaceRoots } = createTempWorkspace();
    try {
      registerSubagentStart(workspaceRoots, {
        subagentId: "sub-003",
        promptId: "C01-P01",
        parentConversationId: "parent-001",
      });

      const state = JSON.parse(
        readFileSync(join(root, "hooks/state/prompt-ids.json"), "utf8"),
      );
      assert.equal(
        isEvalSubagentSession(state, { subagent_id: "sub-003", workspace_roots: [root] }, workspaceRoots),
        true,
      );
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("workspace confinement helpers", () => {
  it("treats repo-root reads and explore-style shell as escapes", () => {
    const { root, runRel } = createTempWorkspace();
    try {
      const scratchRel = `${runRel}/C01-P01/scratch`;
      assert.equal(workspaceReadEscapesScratch(root, scratchRel, "SemanticSearch", { query: "x" }), true);
      assert.equal(workspaceReadEscapesScratch(root, scratchRel, "Read", { path: "README.md" }), true);
      assert.equal(workspaceReadEscapesScratch(root, scratchRel, "Grep", {}), true);
      assert.equal(
        workspaceReadEscapesScratch(root, scratchRel, "Read", { path: `${scratchRel}/hello.py` }),
        false,
      );
      assert.equal(shellCommandExploresRepoRoot(root, scratchRel, "rg eval_model README.md"), true);
      assert.equal(shellCommandExploresRepoRoot(root, scratchRel, `cat ${scratchRel}/hello.py`), false);
      assert.equal(shellCommandExploresRepoRoot(root, scratchRel, "python3 -c 'print(1)'"), false);
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("rewritePathUnderScratch", () => {
  it("mirrors repo-relative paths under the locked per-id scratch", () => {
    const { root, runRel } = createTempWorkspace();
    try {
      const scratchRel = `${runRel}/C01-P01/scratch`;
      assert.equal(
        rewritePathUnderScratch(root, scratchRel, "tests/test_foo.py"),
        `${scratchRel}/tests/test_foo.py`,
      );
      assert.equal(rewritePathUnderScratch(root, scratchRel, ""), null);
      assert.equal(rewritePathUnderScratch(root, "", "hello.py"), null);
      assert.equal(
        rewritePathUnderScratch(root, scratchRel, `${scratchRel}/already.py`),
        null,
      );
    } finally {
      cleanupWorkspace(root);
    }
  });
});
