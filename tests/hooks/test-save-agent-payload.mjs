import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import {
  sanitizePath,
  normalizeSubagentId,
  extractPromptId,
  registerPromptDispatch,
  lookupPromptIdByPromptText,
  resolvePromptId,
  resolveSubagentCapture,
  resolveSubagentTranscriptPath,
  registerSubagentStart,
  registerSubagentStop,
  resetRunState,
  ensurePromptScratchWorkspace,
  resolveScratchRelDir,
  appendResponseRecord,
} from "../../hooks/save-agent-payload-lib.mjs";
import { createTempWorkspace, cleanupWorkspace } from "./helpers/fixture.mjs";

describe("save-agent-payload-lib", () => {
  it("sanitizes absolute paths to workspace-relative", () => {
    const root = "/home/<user>/project";
    assert.equal(
      sanitizePath("/home/<user>/project/prompt-suites/output/out-x/C01-P01/prompt.txt", [root]),
      "prompt-suites/output/out-x/C01-P01/prompt.txt",
    );
  });

  it("strips tool_ prefix from subagent ids", () => {
    assert.equal(normalizeSubagentId("tool_abc-123"), "abc-123");
    assert.equal(normalizeSubagentId("abc-123"), "abc-123");
  });

  it("extracts prompt ids from task metadata", () => {
    assert.equal(extractPromptId("Run eval C01-P01 please"), "C01-P01");
    assert.equal(extractPromptId("no id here"), null);
  });

  it("registers and resolves prompt text via dispatch hash", () => {
    const { root, workspaceRoots, runDir } = createTempWorkspace();
    try {
      resetRunState(workspaceRoots);
      writeFileSync(join(runDir, "C01-P01", "prompt.txt"), "Explain mutual NDAs briefly.", "utf8");
      registerPromptDispatch(workspaceRoots, "C01-P01", "Explain mutual NDAs briefly.");
      assert.equal(
        lookupPromptIdByPromptText(workspaceRoots, "Explain mutual NDAs briefly."),
        "C01-P01",
      );
      assert.equal(
        resolvePromptId(workspaceRoots, "Explain mutual NDAs briefly."),
        "C01-P01",
      );
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("resolves subagent capture from conversation state", () => {
    const { root, workspaceRoots } = createTempWorkspace();
    try {
      resetRunState(workspaceRoots);
      registerSubagentStart(workspaceRoots, {
        subagentId: "tool_sub-001",
        promptId: "C01-P01",
        parentConversationId: "parent-001",
      });
      const capture = resolveSubagentCapture({
        workspace_roots: workspaceRoots,
        conversation_id: "eval-conv-001",
        subagent_id: "tool_sub-001",
      });
      assert.equal(capture.promptId, "C01-P01");

      registerSubagentStop(workspaceRoots, {
        subagentId: "sub-001",
        conversationId: "eval-conv-001",
        promptId: "C01-P01",
      });
      const capture2 = resolveSubagentCapture({
        workspace_roots: workspaceRoots,
        conversation_id: "eval-conv-001",
        subagent_id: "tool_sub-001",
      });
      assert.equal(capture2.promptId, "C01-P01");
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("resolves subagent transcript path from parent transcript_path sibling", () => {
    const { root, workspaceRoots } = createTempWorkspace();
    try {
      const parentTranscript = join(root, "agent-transcripts/parent-001/parent-001.jsonl");
      const subagentTranscript = join(root, "agent-transcripts/parent-001/subagents/eval-conv-001.jsonl");
      mkdirSync(dirname(subagentTranscript), { recursive: true });
      writeFileSync(subagentTranscript, '{"role":"assistant","message":{"content":[{"type":"text","text":"answer"}]}}\n', "utf8");

      const resolved = resolveSubagentTranscriptPath(
        {
          conversation_id: "eval-conv-001",
          parent_conversation_id: "parent-001",
          transcript_path: parentTranscript,
        },
        workspaceRoots,
      );
      assert.equal(resolved, subagentTranscript);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("resolves transcript path via prompt id state when agent_transcript_path is missing", () => {
    const { root, workspaceRoots, runDir } = createTempWorkspace();
    try {
      resetRunState(workspaceRoots);
      const promptText = "Write a denylist scanner with tests.";
      writeFileSync(join(runDir, "C01-P01", "prompt.txt"), promptText, "utf8");
      registerPromptDispatch(workspaceRoots, "C01-P01", promptText);

      const parentId = "executor-001";
      const evalConvId = "eval-conv-001";
      const subagentTranscript = join(root, "agent-transcripts", parentId, "subagents", `${evalConvId}.jsonl`);
      mkdirSync(dirname(subagentTranscript), { recursive: true });
      writeFileSync(
        subagentTranscript,
        JSON.stringify({
          role: "user",
          message: { content: [{ type: "text", text: promptText }] },
        }) + "\n" +
          JSON.stringify({
            role: "assistant",
            message: { content: [{ type: "text", text: "Here is the scanner implementation." }] },
          }) + "\n",
        "utf8",
      );

      registerSubagentStop(workspaceRoots, {
        subagentId: "tool_spawn-001",
        conversationId: evalConvId,
        promptId: "C01-P01",
      });
      registerSubagentStart(workspaceRoots, {
        subagentId: "tool_spawn-001",
        promptId: "C01-P01",
        parentConversationId: parentId,
      });

      const resolved = resolveSubagentTranscriptPath(
        {
          description: "User message",
          task: promptText,
          subagent_id: "tool_spawn-001",
          conversation_id: parentId,
          parent_conversation_id: parentId,
        },
        workspaceRoots,
      );
      assert.equal(resolved, subagentTranscript);
    } finally {
      cleanupWorkspace(root);
    }
  });


  it("locks a distinct scratch dir per prompt id", () => {
    const { root, workspaceRoots, runDir, runRel } = createTempWorkspace();
    try {
      resetRunState(workspaceRoots);
      mkdirSync(join(runDir, "C01-P02"), { recursive: true });
      writeFileSync(join(runDir, "C01-P01", "prompt.txt"), "Prompt A", "utf8");
      writeFileSync(join(runDir, "C01-P02", "prompt.txt"), "Prompt B", "utf8");
      registerPromptDispatch(workspaceRoots, "C01-P01", "Prompt A");
      registerPromptDispatch(workspaceRoots, "C01-P02", "Prompt B");
      const scratchA = ensurePromptScratchWorkspace(workspaceRoots, "C01-P01");
      const scratchB = ensurePromptScratchWorkspace(workspaceRoots, "C01-P02");
      assert.equal(scratchA, `${runRel}/C01-P01/scratch`);
      assert.equal(scratchB, `${runRel}/C01-P02/scratch`);
      assert.notEqual(scratchA, scratchB);
      registerSubagentStart(workspaceRoots, {
        subagentId: "sub-001",
        promptId: "C01-P01",
        parentConversationId: "parent-001",
      });
      const resolved = resolveScratchRelDir(workspaceRoots, {
        workspace_roots: workspaceRoots,
        conversation_id: "eval-conv-001",
        subagent_id: "sub-001",
      });
      assert.equal(resolved, `${runRel}/C01-P01/scratch`);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("appendResponseRecord writes events.jsonl under active run", () => {
    const { root, workspaceRoots } = createTempWorkspace();
    try {
      const { dest } = appendResponseRecord(workspaceRoots, "C01-P01", {
        hook: "afterAgentResponse",
        payload: { text: "visible answer with enough length to matter" },
      });
      assert.match(dest, /C01-P01\/capture\.json$/);
    } finally {
      cleanupWorkspace(root);
    }
  });
});
