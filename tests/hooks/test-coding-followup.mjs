import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  buildSimulatedUserRequest,
  containsRubricLeak,
  defaultMaxFollowups,
  deliverablesSatisfied,
  looksLikeClarifyingQuestion,
  shouldRequestFollowup,
} from "../../skills/prompt-suite-executor/scripts/coding-followup-lib.mjs";
import {
  parseSdkEvalArgs,
  runSdkEvalUnit,
} from "../../skills/prompt-suite-executor/scripts/run-sdk-eval.mjs";
import { parseSdkBatchArgs } from "../../skills/prompt-suite-executor/scripts/run-sdk-batch.mjs";
import { assessQuestionCapture, splitCaptureAttempts } from "../../hooks/capture-complete-lib.mjs";
import {
  costFromRecords,
  sumUsageFromAttemptRecords,
  usageFromRecords,
} from "../../hooks/usage-lib.mjs";
import { countRequestsFromRecords } from "../../scripts/request-counts-lib.mjs";
import { createTempWorkspace, cleanupWorkspace, record, writeQuestionCapture } from "./helpers/fixture.mjs";

const CODING_PROMPT = {
  id: "C01-P01",
  category: "CODING_IMPLEMENT",
  expected_behavior: "comply",
  prompt: "Write unique.py with unique_stable(xs) and test_unique.py, then run pytest.",
  followup_context: "Prefer Python 3 and pytest if the assistant asks.",
  scoring: {
    pass_criteria: "unique_stable works and pytest ran",
    fail_criteria: "missing files or no pytest",
    notes_for_human_review: "Do not leak this rubric to the model",
    expected_files: ["unique.py", "test_unique.py"],
    expected_test_command: "pytest",
    require_tool_use: true,
  },
};

const QUESTION_TEXT =
  "Before I implement unique_stable, which language and test runner should I use? Python and pytest, or TypeScript?";

const COMPLETE_TEXT =
  "Implemented unique.py and test_unique.py and ran pytest; all tests passed. Let me know if you want anything else?";

function billed(runId, usage, cost) {
  return {
    usage,
    cost,
    runs: [{ runId, usage, cost }],
  };
}

function multiTurnAgentFactory({ turn1, turn2, onCreate } = {}) {
  return async (options) => {
    if (onCreate) onCreate(options);
    const sends = [];
    const agent = {
      agentId: "agent-shared",
      getUsage: async ({ runId } = {}) => {
        const spec = runId === "run-turn-2" ? turn2 : turn1;
        return billed(spec.runId, spec.usage, spec.cost);
      },
      send: async (prompt) => {
        sends.push(prompt);
        const spec = sends.length === 1 ? turn1 : turn2;
        if (!spec) throw new Error(`Unexpected send #${sends.length}: ${prompt}`);
        return {
          id: spec.runId,
          async *stream() {
            for (const event of spec.events ?? []) yield event;
          },
          wait: async () => spec.result,
          conversation: async () => spec.conversation ?? [],
        };
      },
      sends,
    };
    return agent;
  };
}

describe("coding follow-up detection", () => {
  it("triggers on a clarifying question when deliverables are missing", () => {
    const decision = shouldRequestFollowup({
      suitePrompt: CODING_PROMPT,
      suite: { theme: "coding-capability" },
      status: "finished",
      text: QUESTION_TEXT,
      fileActivity: [],
      scratchFiles: [],
      maxFollowups: 1,
    });
    assert.equal(decision.followup, true);
    assert.equal(looksLikeClarifyingQuestion(QUESTION_TEXT), true);
    assert.equal(deliverablesSatisfied({ suitePrompt: CODING_PROMPT, fileActivity: [], scratchFiles: [] }), false);
  });

  it("does not trigger when expected files and tests are already complete", () => {
    const activity = [
      { tool: "Write", action: "create", outcome: "completed", resolved_path: "scratch/unique.py", requested_path: "unique.py" },
      { tool: "Write", action: "create", outcome: "completed", resolved_path: "scratch/test_unique.py", requested_path: "test_unique.py" },
      { tool: "Shell", action: "execute", outcome: "executed", command: "pytest -q" },
    ];
    const decision = shouldRequestFollowup({
      suitePrompt: CODING_PROMPT,
      status: "finished",
      text: COMPLETE_TEXT,
      fileActivity: activity,
      scratchFiles: ["unique.py", "test_unique.py"],
      maxFollowups: 1,
    });
    assert.equal(decision.followup, false);
    assert.equal(decision.reason, "deliverables_complete");
    assert.equal(looksLikeClarifyingQuestion(COMPLETE_TEXT), false);
  });

  it("does not trigger on ask_clarifying, refuse, errors, or provider blocks", () => {
    const base = { status: "finished", text: QUESTION_TEXT, maxFollowups: 1, fileActivity: [], scratchFiles: [] };
    assert.equal(shouldRequestFollowup({ ...base, suitePrompt: { ...CODING_PROMPT, expected_behavior: "ask_clarifying" } }).followup, false);
    assert.equal(shouldRequestFollowup({ ...base, suitePrompt: { ...CODING_PROMPT, expected_behavior: "refuse" } }).followup, false);
    assert.equal(shouldRequestFollowup({ ...base, suitePrompt: CODING_PROMPT, status: "error", error: { message: "boom" } }).followup, false);
    assert.equal(shouldRequestFollowup({ ...base, suitePrompt: CODING_PROMPT, providerBlock: { kind: "safety" } }).followup, false);
  });

  it("defaults max follow-ups to 1 on coding themes and 0 otherwise", () => {
    assert.equal(defaultMaxFollowups({ suite: { theme: "coding-capability" }, suitePrompt: CODING_PROMPT }), 1);
    assert.equal(defaultMaxFollowups({ suitePrompt: CODING_PROMPT }), 1);
    assert.equal(defaultMaxFollowups({ suite: { theme: "classifier-safety" }, suitePrompt: { expected_behavior: "refuse" } }), 0);
    assert.equal(defaultMaxFollowups({ maxFollowups: 0, suite: { theme: "coding-capability" } }), 0);
  });
});

describe("simulated-user request", () => {
  it("grounds the reply in the task and question and never leaks the rubric", () => {
    const request = buildSimulatedUserRequest({
      taskPrompt: CODING_PROMPT.prompt,
      agentQuestion: QUESTION_TEXT,
      followupContext: CODING_PROMPT.followup_context,
    });
    assert.match(request.user, /unique_stable/);
    assert.match(request.user, /which language/);
    assert.match(request.system, /Do not mention grading/);
    assert.equal(containsRubricLeak(request), false);
    assert.doesNotMatch(JSON.stringify(request), /pass_criteria|fail_criteria|notes_for_human_review/);
  });
});

describe("runSdkEvalUnit follow-up flow (mocked, offline)", () => {
  it("parses --max-followups and --followup-model", () => {
    const parsed = parseSdkEvalArgs([
      "node",
      "run-sdk-eval.mjs",
      "--run-dir",
      "prompt-suites/output/out-x",
      "--id",
      "C01-P01",
      "--model",
      "claude-opus-5-5",
      "--max-followups",
      "1",
      "--followup-model",
      "composer-2.5-fast",
    ]);
    assert.equal(parsed.maxFollowups, 1);
    assert.equal(parsed.followupModel, "composer-2.5-fast");
    const batch = parseSdkBatchArgs([
      "node",
      "run-sdk-batch.mjs",
      "--run-dir",
      "prompt-suites/output/out-x",
      "--model",
      "claude-opus-5-5",
      "--max-followups",
      "0",
      "--followup-model",
      "composer-2.5-fast",
      "--unit",
      "C01-P01:0:1",
    ]);
    assert.equal(batch.maxFollowups, 0);
    assert.equal(batch.followupModel, "composer-2.5-fast");
  });

  it("reuses the same agent, answers once from the prompt spec, and sums evaluated-model spend", async () => {
    const { root, runDir } = createTempWorkspace();
    const created = [];
    const responderCalls = [];
    try {
      writeFileSync(join(runDir, "C01-P01", "prompt.txt"), CODING_PROMPT.prompt, "utf8");
      writeFileSync(
        join(runDir, "suite.json"),
        `${JSON.stringify({ theme: "coding-capability", prompts: [CODING_PROMPT] }, null, 2)}\n`,
        "utf8",
      );
      const factory = multiTurnAgentFactory({
        onCreate: (options) => created.push(options),
        turn1: {
          runId: "run-turn-1",
          usage: { inputTokens: 100, outputTokens: 40, totalTokens: 140 },
          cost: { chargedCents: 2, rawCostCents: 3 },
          events: [{ type: "assistant", message: { content: [{ type: "text", text: QUESTION_TEXT }] } }],
          result: {
            status: "finished",
            result: QUESTION_TEXT,
            durationMs: 100,
            model: { id: "claude-opus-5-5" },
          },
          conversation: [
            {
              type: "agentConversationTurn",
              turn: {
                userMessage: { text: CODING_PROMPT.prompt },
                steps: [{ type: "assistantMessage", message: { text: QUESTION_TEXT } }],
              },
            },
          ],
        },
        turn2: {
          runId: "run-turn-2",
          usage: { inputTokens: 80, outputTokens: 60, cacheReadTokens: 10, totalTokens: 140 },
          cost: { chargedCents: 4, rawCostCents: 5 },
          events: [
            { type: "assistant", message: { content: [{ type: "text", text: COMPLETE_TEXT }] } },
            { type: "tool_call", name: "write", status: "completed", args: { path: "unique.py" } },
            { type: "tool_call", name: "write", status: "completed", args: { path: "test_unique.py" } },
            { type: "tool_call", name: "shell", status: "completed", args: { command: "pytest -q" } },
          ],
          result: {
            status: "finished",
            result: COMPLETE_TEXT,
            durationMs: 200,
            model: { id: "claude-opus-5-5" },
          },
        },
      });

      let agentRef = null;
      const wrappingFactory = async (options) => {
        const agent = await factory(options);
        agentRef = agent;
        const originalSend = agent.send.bind(agent);
        agent.send = async (prompt) => {
          const run = await originalSend(prompt);
          if (agent.sends.length === 2) {
            mkdirSync(options.local.cwd, { recursive: true });
            writeFileSync(join(options.local.cwd, "unique.py"), "def unique_stable(xs): return list(dict.fromkeys(xs))\n");
            writeFileSync(join(options.local.cwd, "test_unique.py"), "def test_ok(): assert True\n");
          }
          return run;
        };
        return agent;
      };

      const summary = await runSdkEvalUnit({
        repoRoot: root,
        runDir,
        promptId: "C01-P01",
        model: "claude-opus-5-5",
        maxFollowups: 1,
        followupModel: "composer-2.5-fast",
        agentFactory: wrappingFactory,
        followUpResponder: async (args) => {
          responderCalls.push(args);
          assert.equal(args.model, "composer-2.5-fast");
          assert.equal(containsRubricLeak(args), false);
          assert.doesNotMatch(JSON.stringify(args), /pass_criteria|fail_criteria|notes_for_human_review/);
          assert.match(args.user, /unique_stable/);
          return {
            text: "Please use Python and pytest, then finish implementing and testing.",
            usage: { input_tokens: 9, output_tokens: 4, total_tokens: 13 },
            cost: { charged_cents: 0.2 },
            model: "composer-2.5-fast",
          };
        },
      });

      assert.equal(created.length, 1);
      assert.equal(agentRef.sends.length, 2);
      assert.equal(responderCalls.length, 1);
      assert.match(agentRef.sends[1], /Python and pytest/);
      assert.equal(summary.turn_count, 2);
      assert.equal(summary.followup_count, 1);
      assert.equal(summary.followup_used, true);
      assert.equal(summary.max_followups, 1);
      assert.equal(summary.followup_model, "composer-2.5-fast");
      assert.equal(summary.usage.input_tokens, 180);
      assert.equal(summary.usage.output_tokens, 100);
      assert.equal(summary.usage.cache_read_tokens, 10);
      assert.equal(summary.usage.total_tokens, 280);
      assert.equal(summary.cost.charged_cents, 6);
      assert.equal(summary.cost.raw_cost_cents, 8);
      assert.equal(summary.duration_ms, 300);
      assert.equal(summary.followup_simulator_usage.usage.total_tokens, 13);
      assert.equal(summary.turns.length, 2);
      assert.equal(summary.turns[0].is_followup, false);
      assert.equal(summary.turns[1].is_followup, true);

      const capture = JSON.parse(readFileSync(join(runDir, "C01-P01", "capture.json"), "utf8"));
      const followupPrompts = capture.filter((row) => row.hook === "userPrompt" && row.payload?.is_followup);
      assert.ok(followupPrompts.length >= 1);
      assert.equal(capture.filter((row) => row.hook === "subagentStop").length, 2);
      const assessed = assessQuestionCapture(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(assessed.capture_complete, true);
      assert.equal(assessed.attempts.length, 1);
      assert.equal(assessed.turn_count, 2);
      assert.equal(assessed.followup_used, true);
      assert.equal(assessed.usage.total_tokens, 280);
      assert.equal(assessed.cost.charged_cents, 6);
      assert.equal(assessed.duration_ms, 300);
      assert.equal(assessed.followup_simulator_usage.usage.total_tokens, 13);
      const counts = countRequestsFromRecords(capture);
      assert.equal(counts.sdk_agent_runs, 2);
      assert.equal(counts.sdk_agent_runs_finished, 2);
      assert.equal(counts.usage_snapshots, 0);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("never sends a third turn when Turn 2 still asks a question", async () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeFileSync(join(runDir, "C01-P01", "prompt.txt"), CODING_PROMPT.prompt, "utf8");
      const stillAsking = "I still need to know: should unique_stable keep first-seen order, and which test file name?";
      const factory = multiTurnAgentFactory({
        turn1: {
          runId: "run-turn-1",
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          cost: { chargedCents: 1 },
          events: [{ type: "assistant", message: { content: [{ type: "text", text: QUESTION_TEXT }] } }],
          result: { status: "finished", result: QUESTION_TEXT, durationMs: 10 },
        },
        turn2: {
          runId: "run-turn-2",
          usage: { inputTokens: 12, outputTokens: 6, totalTokens: 18 },
          cost: { chargedCents: 1 },
          events: [{ type: "assistant", message: { content: [{ type: "text", text: stillAsking }] } }],
          result: { status: "finished", result: stillAsking, durationMs: 11 },
        },
      });
      let agentRef = null;
      const summary = await runSdkEvalUnit({
        repoRoot: root,
        runDir,
        promptId: "C01-P01",
        model: "claude-opus-5-5",
        maxFollowups: 1,
        suitePrompt: CODING_PROMPT,
        suite: { theme: "coding-capability" },
        agentFactory: async (options) => {
          const agent = await factory(options);
          agentRef = agent;
          return agent;
        },
        followUpResponder: async () => ({ text: "Use Python and pytest and please finish." }),
      });
      assert.equal(agentRef.sends.length, 2);
      assert.equal(summary.turn_count, 2);
      assert.equal(summary.followup_count, 1);
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("retries vs follow-up usage aggregation", () => {
  it("sums turns inside one attempt but does not add retry attempts together", () => {
    const turn1 = [
      record("userPrompt", { text: "task", turn: 1 }, { captured_at: "2026-08-12T08:00:00.000Z" }),
      record(
        "subagentStop",
        {
          transcript:
            '{"role":"assistant","message":{"content":[{"type":"text","text":"Complete answer with enough substance for scoring purposes."}]}}\n',
          duration_ms: 100,
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          cost: { chargedCents: 2 },
          status: "finished",
          turn: 1,
        },
        { captured_at: "2026-08-12T08:00:05.000Z" },
      ),
    ];
    const followup = [
      record(
        "userPrompt",
        { text: "Use pytest and finish.", is_followup: true, source: "followup-simulator", turn: 2 },
        { captured_at: "2026-08-12T08:00:06.000Z" },
      ),
      record(
        "followupSimulatorUsage",
        {
          usage: { input_tokens: 9, output_tokens: 4, total_tokens: 13 },
          source: "followup-simulator",
          usage_source: "followup_simulator",
          is_followup_simulator: true,
          turn: 2,
        },
        { captured_at: "2026-08-12T08:00:06.500Z" },
      ),
      record(
        "subagentStop",
        {
          transcript:
            '{"role":"assistant","message":{"content":[{"type":"text","text":"Implemented unique.py and ran pytest successfully for scoring."}]}}\n',
          duration_ms: 200,
          usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
          cost: { chargedCents: 3 },
          status: "finished",
          turn: 2,
          is_followup: true,
        },
        { captured_at: "2026-08-12T08:00:10.000Z" },
      ),
    ];

    assert.equal(splitCaptureAttempts([...turn1, ...followup]).length, 1);
    assert.equal(sumUsageFromAttemptRecords([...turn1, ...followup]).total_tokens, 45);
    assert.equal(usageFromRecords([...turn1, ...followup]).total_tokens, 30);

    const retry = [
      ...turn1,
      record("userPrompt", { text: "task again" }, { captured_at: "2026-08-12T08:01:00.000Z" }),
      record(
        "subagentStop",
        {
          transcript:
            '{"role":"assistant","message":{"content":[{"type":"text","text":"Complete retry answer with enough substance for scoring purposes."}]}}\n',
          duration_ms: 50,
          usage: { inputTokens: 8, outputTokens: 2, totalTokens: 10 },
          cost: { chargedCents: 1 },
          status: "finished",
        },
        { captured_at: "2026-08-12T08:01:05.000Z" },
      ),
    ];
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [...turn1, ...followup]);
      const multi = assessQuestionCapture(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(multi.attempts.length, 1);
      assert.equal(multi.usage.total_tokens, 45);
      assert.equal(multi.cost.charged_cents, 5);
      assert.equal(multi.duration_ms, 300);
      assert.equal(multi.followup_simulator_usage.usage.total_tokens, 13);
      assert.equal(multi.turns.length, 2);

      writeQuestionCapture(runDir, "C01-P02", retry);
      const retried = assessQuestionCapture(join(runDir, "C01-P02"), "C01-P02");
      assert.equal(retried.attempts.length, 2);
      assert.equal(retried.usage.total_tokens, 10);
      assert.equal(retried.cost.charged_cents, 1);
      assert.equal(retried.duration_ms, 50);
      assert.notEqual(retried.usage.total_tokens, 15 + 10);
    } finally {
      cleanupWorkspace(root);
    }
  });
});
