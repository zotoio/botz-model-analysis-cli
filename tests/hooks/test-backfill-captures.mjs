import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import {
  assessQuestionCapture,
  isCaptureComplete,
} from "../../hooks/capture-complete-lib.mjs";
import { loadQuestionCaptureRecords } from "../../hooks/response-jsonl-format-lib.mjs";
import { findPromptIdByPromptTextInRun } from "../../hooks/save-agent-payload-lib.mjs";
import { createTempWorkspace, cleanupWorkspace, record, writeQuestionCapture } from "./helpers/fixture.mjs";

const REPO_ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const BACKFILL_SCRIPT = join(
  REPO_ROOT,
  "skills/prompt-suite-executor/scripts/backfill-subagent-captures.mjs",
);

function workspaceFromArgs(args) {
  const index = args.indexOf("--run-dir");
  if (index === -1 || args[index + 1] == null) {
    throw new Error("runBackfill requires --run-dir in a temp workspace");
  }
  const runDir = args[index + 1];
  const marker = "/prompt-suites/output/";
  const at = runDir.indexOf(marker);
  if (at === -1) throw new Error(`Cannot infer workspace from ${runDir}`);
  return runDir.slice(0, at);
}

function runBackfill(args) {
  const workspaceRoot = workspaceFromArgs(args);
  return spawnSync(process.execPath, [BACKFILL_SCRIPT, ...args], {
    encoding: "utf8",
    cwd: REPO_ROOT,
    env: { ...process.env, CURSOR_PROJECT_DIR: workspaceRoot },
  });
}

function runBackfillAsync(args) {
  return new Promise((resolveRun, rejectRun) => {
    const workspaceRoot = workspaceFromArgs(args);
    const child = spawn(process.execPath, [BACKFILL_SCRIPT, ...args], {
      cwd: REPO_ROOT,
      env: { ...process.env, CURSOR_PROJECT_DIR: workspaceRoot },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", rejectRun);
    child.once("close", (status, signal) => {
      resolveRun({ status, signal, stdout, stderr });
    });
  });
}

function transcriptJsonl(promptText, assistantText, terminal = null) {
  const records = [
    {
      role: "user",
      message: { content: [{ type: "text", text: promptText }] },
    },
    {
      role: "assistant",
      message: { content: [{ type: "text", text: assistantText }] },
    },
  ];
  if (terminal) records.push({ type: "turn_ended", ...terminal });
  return `${records.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
}

function writeTranscript(root, parentId, conversationId, contents) {
  const path = join(root, "agent-transcripts", parentId, "subagents", `${conversationId}.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, "utf8");
  return path;
}

function setupPrompt(runDir, promptId, promptText, conversationId = null) {
  mkdirSync(join(runDir, promptId), { recursive: true });
  writeFileSync(join(runDir, promptId, "prompt.txt"), promptText, "utf8");
  writeQuestionCapture(runDir, promptId, [
    record("userPrompt", { text: promptText }, { conversation_id: conversationId }),
  ]);
}

describe("findPromptIdByPromptTextInRun", () => {
  it("matches prompt text against prompt.txt in a run directory", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      mkdirSync(join(runDir, "C01-P02"), { recursive: true });
      writeFileSync(join(runDir, "C01-P02", "prompt.txt"), "Second prompt text.", "utf8");
      assert.equal(findPromptIdByPromptTextInRun(runDir, "Second prompt text."), "C01-P02");
      assert.equal(findPromptIdByPromptTextInRun(runDir, "missing"), null);
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("backfill-subagent-captures.mjs", () => {
  it("appends subagentStop records only from successful terminal transcripts", () => {
    const { root, runDir } = createTempWorkspace();
    const parentId = "executor-001";
    const evalConvId = "eval-conv-backfill";
    const promptText = "Summarize the tradeoffs of event-driven architecture.";
    const answer = "Event-driven architecture improves decoupling but adds operational complexity.";

    try {
      setupPrompt(runDir, "C02-P01", promptText);
      writeTranscript(
        root,
        parentId,
        evalConvId,
        transcriptJsonl(promptText, answer, { status: "success" }),
      );

      const before = assessQuestionCapture(join(runDir, "C02-P01"), "C02-P01");
      assert.equal(before.capture_complete, false);

      const result = runBackfill([
        "--run-dir",
        runDir,
        "--parent-conversation-id",
        parentId,
        "--workspace-root",
        root,
        "--id",
        "C02-P01",
      ]);
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.backfilled.length, 1);
      assert.equal(report.backfilled[0].prompt_id, "C02-P01");
      assert.equal(report.selected_candidates[0].terminal_status, "success");
      assert.equal(result.stdout.includes(promptText), false);
      assert.equal(result.stdout.includes(answer), false);

      const after = assessQuestionCapture(join(runDir, "C02-P01"), "C02-P01");
      assert.equal(after.capture_complete, true);
      assert.equal(after.response_source, "subagentStop");

      const records = loadQuestionCaptureRecords(join(runDir, "C02-P01"), "C02-P01");
      assert.ok(records.some((r) => r.hook === "subagentStop" && r.payload.backfill === true));
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("--dry-run reports completed candidates without writing events", () => {
    const { root, runDir } = createTempWorkspace();
    const parentId = "executor-dry";
    const promptText = "Dry run prompt for backfill testing.";

    try {
      setupPrompt(runDir, "C03-P01", promptText);
      writeTranscript(
        root,
        parentId,
        "eval-dry",
        transcriptJsonl(
          promptText,
          "Dry-run assistant answer with enough substance.",
          { status: "success" },
        ),
      );

      const eventsPath = join(runDir, "C03-P01", "events.jsonl");
      const before = readFileSync(eventsPath, "utf8");

      const result = runBackfill([
        "--run-dir",
        runDir,
        "--parent-conversation-id",
        parentId,
        "--workspace-root",
        root,
        "--id",
        "C03-P01",
        "--dry-run",
      ]);
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.dry_run, true);
      assert.equal(report.completion_status, "dry_run_ready");
      assert.equal(report.backfilled[0].prompt_id, "C03-P01");
      assert.equal(readFileSync(eventsPath, "utf8"), before);
      assert.equal(isCaptureComplete(assessQuestionCapture(join(runDir, "C03-P01"), "C03-P01")), false);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("does not backfill a partial transcript without terminal turn_ended", () => {
    const { root, runDir } = createTempWorkspace();
    const parentId = "executor-partial";
    const promptText = "Explain why partial transcripts are unsafe.";

    try {
      setupPrompt(runDir, "C04-P01", promptText);
      writeTranscript(
        root,
        parentId,
        "eval-partial",
        transcriptJsonl(promptText, "This answer is still being written and must not be captured."),
      );

      const result = runBackfill([
        "--run-dir",
        runDir,
        "--parent-conversation-id",
        parentId,
        "--workspace-root",
        root,
        "--id",
        "C04-P01",
      ]);
      assert.equal(result.status, 1);
      const report = JSON.parse(result.stdout);
      assert.equal(report.backfilled.length, 0);
      assert.equal(report.partial_transcripts[0].reason, "missing_terminal_turn_ended");
      assert.deepEqual(report.pending, [
        { prompt_id: "C04-P01", reason: "transcript_not_terminal" },
      ]);
      const records = loadQuestionCaptureRecords(join(runDir, "C04-P01"), "C04-P01");
      assert.equal(records.some((entry) => entry.hook === "subagentStop"), false);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("waits until a partial transcript gains a successful terminal record", async () => {
    const { root, runDir } = createTempWorkspace();
    const parentId = "executor-wait";
    const promptText = "Wait for my complete response before capture.";

    try {
      setupPrompt(runDir, "C05-P01", promptText);
      const transcriptPath = writeTranscript(
        root,
        parentId,
        "eval-wait",
        transcriptJsonl(promptText, "This complete answer appears before the terminal event."),
      );

      const resultPromise = runBackfillAsync([
        "--run-dir",
        runDir,
        "--parent-conversation-id",
        parentId,
        "--workspace-root",
        root,
        "--id",
        "C05-P01",
        "--wait",
        "--timeout-ms",
        "500",
        "--poll-ms",
        "10",
      ]);
      const timer = setTimeout(() => {
        appendFileSync(
          transcriptPath,
          `${JSON.stringify({ type: "turn_ended", status: "success" })}\n`,
          "utf8",
        );
      }, 40);
      const result = await resultPromise;
      clearTimeout(timer);

      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.completion_status, "complete");
      assert.equal(report.backfilled[0].transcript, "eval-wait.jsonl");
      assert.ok(report.polls >= 1);
      assert.equal(hasCompleteCaptureForTest(runDir, "C05-P01"), true);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("auto-resolves the parent conversation from run userPrompt events", () => {
    const { root, runDir } = createTempWorkspace();
    const parentId = "executor-auto-events";
    const promptText = "Resolve the executor transcript parent automatically.";

    try {
      setupPrompt(runDir, "C06-P01", promptText, parentId);
      writeTranscript(
        root,
        parentId,
        "eval-auto-events",
        transcriptJsonl(promptText, "The run event supplies the correct executor parent identifier.", {
          status: "success",
        }),
      );

      const result = runBackfill([
        "--run-dir",
        runDir,
        "--workspace-root",
        root,
        "--id",
        "C06-P01",
      ]);
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.parent_conversation_id, parentId);
      assert.equal(report.parent_resolution, "run userPrompt events");
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("falls back to prompt state when run events lack a parent id", () => {
    const { root, runDir } = createTempWorkspace();
    const parentId = "executor-auto-state";
    const promptText = "Resolve the parent from prompt hook state.";

    try {
      setupPrompt(runDir, "C07-P01", promptText);
      writeFileSync(
        join(root, "hooks/state/prompt-ids.json"),
        `${JSON.stringify({
          by_subagent_id: {},
          by_conversation_id: {},
          subagent_conversations: {},
          parent_conversation_ids: { [parentId]: true },
          pending_prompt_ids: [
            {
              promptId: "C07-P01",
              parentConversationId: parentId,
              registered_at: "2026-08-13T00:00:00.000Z",
            },
          ],
          dispatch_by_prompt_hash: {},
        }, null, 2)}\n`,
        "utf8",
      );
      writeTranscript(
        root,
        parentId,
        "eval-auto-state",
        transcriptJsonl(promptText, "Prompt state supplies the executor parent identifier safely.", {
          status: "success",
        }),
      );

      const result = runBackfill([
        "--run-dir",
        runDir,
        "--workspace-root",
        root,
        "--id",
        "C07-P01",
      ]);
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.parent_conversation_id, parentId);
      assert.equal(report.parent_resolution, "prompt state pending dispatches");
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("prefers the latest successful retry and longest output on a timestamp tie", () => {
    const { root, runDir } = createTempWorkspace();
    const parentId = "executor-retries";
    const promptText = "Choose the best completed retry deterministically.";

    try {
      setupPrompt(runDir, "C08-P01", promptText);
      writeTranscript(
        root,
        parentId,
        "retry-old",
        transcriptJsonl(
          promptText,
          "This older retry is deliberately much longer than either latest retry, but must lose.",
          { status: "success", timestamp: "2026-08-13T00:00:00.000Z" },
        ),
      );
      writeTranscript(
        root,
        parentId,
        "retry-short",
        transcriptJsonl(promptText, "The latest short retry is substantive.", {
          status: "success",
          timestamp: "2026-08-13T00:00:01.000Z",
        }),
      );
      writeTranscript(
        root,
        parentId,
        "retry-long",
        transcriptJsonl(
          promptText,
          "The latest longer retry wins the equal-timestamp tie deterministically.",
          { status: "success", timestamp: "2026-08-13T00:00:01.000Z" },
        ),
      );

      const result = runBackfill([
        "--run-dir",
        runDir,
        "--parent-conversation-id",
        parentId,
        "--workspace-root",
        root,
        "--id",
        "C08-P01",
      ]);
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.selected_candidates[0].transcript, "retry-long.jsonl");
      assert.equal(report.alternates[0].selected.transcript, "retry-long.jsonl");
      assert.equal(report.alternates[0].alternates.length, 2);

      const records = loadQuestionCaptureRecords(join(runDir, "C08-P01"), "C08-P01");
      const backfill = records.find((entry) => entry.hook === "subagentStop");
      assert.equal(backfill.conversation_id, "retry-long");
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("surfaces a terminal non-success without trusting or waiting on it", () => {
    const { root, runDir } = createTempWorkspace();
    const parentId = "executor-aborted";
    const promptText = "Do not trust an aborted response.";

    try {
      setupPrompt(runDir, "C09-P01", promptText);
      writeTranscript(
        root,
        parentId,
        "eval-aborted",
        transcriptJsonl(promptText, "This answer ended in an aborted turn and is unusable.", {
          status: "aborted",
        }),
      );

      const result = runBackfill([
        "--run-dir",
        runDir,
        "--parent-conversation-id",
        parentId,
        "--workspace-root",
        root,
        "--id",
        "C09-P01",
        "--wait",
        "--timeout-ms",
        "200",
        "--poll-ms",
        "5",
      ]);
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.completion_status, "observed_incomplete");
      assert.deepEqual(report.incomplete_ids, ["C09-P01"]);
      assert.deepEqual(report.timed_out_ids, []);
      assert.equal(report.non_success_transcripts[0].terminal_status, "aborted");
      assert.equal(report.errors[0].type, "terminal_non_success");
      assert.equal(report.backfilled.length, 0);
      const records = loadQuestionCaptureRecords(join(runDir, "C09-P01"), "C09-P01");
      assert.equal(records.some((entry) => entry.hook === "subagentStop"), false);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("times out while the selected transcript remains partial", () => {
    const { root, runDir } = createTempWorkspace();
    const parentId = "executor-timeout";
    const promptText = "Keep waiting while this transcript is partial.";

    try {
      setupPrompt(runDir, "C10-P01", promptText);
      writeTranscript(
        root,
        parentId,
        "eval-timeout",
        transcriptJsonl(promptText, "This response never receives a terminal record."),
      );

      const result = runBackfill([
        "--run-dir",
        runDir,
        "--parent-conversation-id",
        parentId,
        "--workspace-root",
        root,
        "--id",
        "C10-P01",
        "--wait",
        "--timeout-ms",
        "40",
        "--poll-ms",
        "5",
      ]);
      assert.equal(result.status, 1);
      const report = JSON.parse(result.stdout);
      assert.equal(report.completion_status, "timed_out");
      assert.deepEqual(report.timed_out_ids, ["C10-P01"]);
      assert.equal(report.partial_transcripts[0].reason, "missing_terminal_turn_ended");
      assert.equal(report.backfilled.length, 0);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("pins harvest to --agent-id without parent conversation resolution", () => {
    const { root, runDir } = createTempWorkspace();
    const parentId = "executor-agent-pin";
    const otherParent = "other-parent";
    const promptText = "Pin this answer to the recorded Task agent id.";
    const answer = "Pinned assistant answer with enough substance for backfill.";

    try {
      setupPrompt(runDir, "C12-P01", promptText);
      writeTranscript(
        root,
        otherParent,
        "wrong-eval-id",
        transcriptJsonl(promptText, "Wrong sibling transcript must not be selected.", {
          status: "success",
        }),
      );
      writeTranscript(
        root,
        parentId,
        "pinned-eval-id",
        transcriptJsonl(promptText, answer, { status: "success" }),
      );

      const result = runBackfill([
        "--run-dir",
        runDir,
        "--workspace-root",
        root,
        "--id",
        "C12-P01",
        "--agent-id",
        "C12-P01:pinned-eval-id",
      ]);
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.parent_resolution, "agent_id");
      assert.equal(report.agent_ids["C12-P01"], "pinned-eval-id");
      assert.equal(report.selected_candidates[0].transcript, "pinned-eval-id.jsonl");
      assert.equal(report.backfilled[0].prompt_id, "C12-P01");
      assert.equal(
        isCaptureComplete(assessQuestionCapture(join(runDir, "C12-P01"), "C12-P01")),
        true,
      );
    } finally {
      cleanupWorkspace(root);
    }
  });

    it("ignores prior-attempt transcripts while waiting for a retry", async () => {
    const { root, runDir } = createTempWorkspace();
    const parentId = "executor-retry-wait";
    const promptText = "Wait for the newly dispatched retry transcript.";

    try {
      setupPrompt(runDir, "C11-P01", promptText);
      const stalePath = writeTranscript(
        root,
        parentId,
        "retry-stale-abort",
        transcriptJsonl(promptText, "The prior attempt aborted and must not settle this retry.", {
          status: "aborted",
        }),
      );
      const staleTime = new Date(Date.now() - 10_000);
      utimesSync(stalePath, staleTime, staleTime);
      writeFileSync(
        join(runDir, "capture-status.json"),
        `${JSON.stringify({
          attempts: {
            "C11-P01": {
              count: 1,
              last_retry_at: new Date().toISOString(),
            },
          },
        })}\n`,
        "utf8",
      );

      const resultPromise = runBackfillAsync([
        "--run-dir",
        runDir,
        "--parent-conversation-id",
        parentId,
        "--workspace-root",
        root,
        "--id",
        "C11-P01",
        "--wait",
        "--timeout-ms",
        "500",
        "--poll-ms",
        "10",
      ]);
      const timer = setTimeout(() => {
        writeTranscript(
          root,
          parentId,
          "retry-current-success",
          transcriptJsonl(promptText, "The newly dispatched retry completed successfully and is selected.", {
            status: "success",
          }),
        );
      }, 40);
      const result = await resultPromise;
      clearTimeout(timer);

      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.selected_candidates[0].transcript, "retry-current-success.jsonl");
      assert.equal(report.ignored_stale_transcripts[0].transcript, "retry-stale-abort.jsonl");
      assert.equal(report.backfilled[0].transcript, "retry-current-success.jsonl");
    } finally {
      cleanupWorkspace(root);
    }
  });
});

function hasCompleteCaptureForTest(runDir, promptId) {
  return isCaptureComplete(assessQuestionCapture(join(runDir, promptId), promptId));
}
