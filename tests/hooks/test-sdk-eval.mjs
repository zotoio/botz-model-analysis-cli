import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  mapSdkEvent,
  conversationToTranscript,
  buildSubagentStopPayload,
  normalizeSdkToolName,
  extractToolPath,
} from "../../skills/prompt-suite-executor/scripts/map-sdk-capture.mjs";
import {
  buildAgentCreateOptions,
  harvestCloudArtifacts,
  normalizeEvalRuntime,
  parseSdkEvalArgs,
  runSdkEvalUnit,
} from "../../skills/prompt-suite-executor/scripts/run-sdk-eval.mjs";
import { parseUnitToken, runLockedIdPool, runSdkBatch } from "../../skills/prompt-suite-executor/scripts/run-sdk-batch.mjs";
import { createTempWorkspace, cleanupWorkspace } from "./helpers/fixture.mjs";
import { assessQuestionCapture } from "../../hooks/capture-complete-lib.mjs";

const COMPLETE_TEXT = "Complete answer with enough substance for scoring purposes.";

function stubAgentFactory({
  events = [],
  result,
  turns,
  files,
  artifacts = [],
  billed = null,
  expectCloud = false,
} = {}) {
  return async (options) => {
    if (expectCloud) {
      assert.deepEqual(options.cloud, { repos: [] });
      assert.equal(options.local, undefined);
    } else {
      assert.equal(options.local?.sandboxOptions?.enabled, true);
      assert.deepEqual(options.local?.settingSources, []);
    }
    const cwd = options.local?.cwd;
    if (files && cwd) {
      mkdirSync(cwd, { recursive: true });
      for (const [name, body] of Object.entries(files)) {
        writeFileSync(join(cwd, name), body);
      }
    }
    return {
      agentId: "agent-stub",
      listArtifacts: async () => artifacts.map((item) => ({ path: item.path })),
      downloadArtifact: async (path) => {
        const hit = artifacts.find((item) => item.path === path);
        return hit?.body ?? null;
      },
      getUsage: async () =>
        billed ?? {
          usage: { inputTokens: 11, outputTokens: 22, totalTokens: 33 },
          cost: { chargedCents: 5, rawCostCents: 8 },
          runs: [{ runId: "run-stub", usage: { totalTokens: 33 }, cost: { chargedCents: 5 } }],
        },
      send: async () => ({
        id: "run-stub",
        async *stream() {
          for (const event of events) yield event;
        },
        wait: async () =>
          result ?? {
            status: "finished",
            result: COMPLETE_TEXT,
            durationMs: 42,
            usage: { inputTokens: 11, outputTokens: 22, totalTokens: 33 },
            model: { id: "composer-2.5-fast" },
          },
        conversation: async () =>
          turns ?? [
            {
              type: "agentConversationTurn",
              turn: {
                userMessage: { text: "Write a hello-world function." },
                steps: [{ type: "assistantMessage", message: { text: COMPLETE_TEXT } }],
              },
            },
          ],
      }),
    };
  };
}

describe("mapSdkEvent", () => {
  it("maps thinking, assistant text, and tool calls onto hook names", () => {
    assert.equal(normalizeSdkToolName("write"), "Write");
    assert.equal(extractToolPath({ path: "hello.py" }), "hello.py");

    assert.deepEqual(mapSdkEvent({ type: "thinking", text: "planning" }).hook, "afterAgentThought");
    assert.equal(
      mapSdkEvent({
        type: "assistant",
        message: { content: [{ type: "text", text: COMPLETE_TEXT }] },
      }).hook,
      "afterAgentResponse",
    );
    const tool = mapSdkEvent({
      type: "tool_call",
      name: "write",
      status: "completed",
      args: { path: "hello.py" },
      call_id: "c1",
    });
    assert.equal(tool.hook, "fileActivity");
    assert.equal(tool.payload.tool, "Write");
    assert.equal(tool.payload.outcome, "completed");
    assert.equal(mapSdkEvent({ type: "system", subtype: "init" }), null);
  });

  it("marks a completed tool call with an error result as denied or failed", () => {
    const blocked = mapSdkEvent({
      type: "tool_call",
      name: "edit",
      status: "completed",
      args: { path: "prompt-suites/output/run/Q1/scratch/a.py" },
      result: { status: "error", error: { message: "Read permission denied (.cursorignore)" } },
      call_id: "c2",
    });
    assert.equal(blocked.payload.outcome, "denied");
    assert.match(blocked.payload.reason, /permission denied/);
    assert.equal(blocked.payload.sdk_status, "completed");
    assert.equal(blocked.payload.sdk_result_status, "error");

    const failed = mapSdkEvent({
      type: "tool_call",
      name: "write",
      status: "completed",
      args: { path: "a.py" },
      result: { status: "error", error: "disk full" },
    });
    assert.equal(failed.payload.outcome, "failed");
    assert.equal(failed.payload.reason, "disk full");

    const ok = mapSdkEvent({
      type: "tool_call",
      name: "write",
      status: "completed",
      args: { path: "a.py" },
      result: { status: "success", value: {} },
    });
    assert.equal(ok.payload.outcome, "completed");
    assert.equal(ok.payload.reason, null);
    assert.equal(ok.payload.sdk_result_status, "success");
  });

  it("flattens conversation turns into assistant transcript lines", () => {
    const transcript = conversationToTranscript([
      {
        type: "agentConversationTurn",
        turn: {
          userMessage: { text: "hi" },
          steps: [{ type: "assistantMessage", message: { text: COMPLETE_TEXT } }],
        },
      },
    ]);
    assert.equal(transcript[1].role, "assistant");
    const payload = buildSubagentStopPayload({
      result: { result: COMPLETE_TEXT, status: "finished", durationMs: 9 },
      turns: [
        {
          type: "agentConversationTurn",
          turn: { steps: [{ type: "assistantMessage", message: { text: COMPLETE_TEXT } }] },
        },
      ],
    });
    assert.equal(payload.source, "sdk");
    assert.equal(payload.duration_ms, 9);
  });
});

describe("runSdkEvalUnit", () => {
  it("writes capture beside locked scratch and snapshots files created in cwd", async () => {
    const { root, runDir, runRel } = createTempWorkspace();
    try {
      writeFileSync(join(runDir, "C01-P01", "prompt.txt"), "Write a hello-world function.", "utf8");
      const summary = await runSdkEvalUnit({
        repoRoot: root,
        runDir,
        promptId: "C01-P01",
        model: "composer-2.5-fast",
        agentFactory: stubAgentFactory({
          events: [
            {
              type: "assistant",
              message: { content: [{ type: "text", text: COMPLETE_TEXT }] },
            },
            {
              type: "tool_call",
              name: "write",
              status: "completed",
              args: { path: "hello.py" },
            },
          ],
          files: { "hello.py": "print('hi')\n" },
        }),
      });
      assert.equal(summary.ok, true);
      assert.equal(summary.scratch, `${runRel}/C01-P01/scratch`);
      assert.equal(existsSync(join(runDir, "C01-P01", "scratch", "hello.py")), true);
      assert.equal(existsSync(join(runDir, "C01-P01", "events.jsonl")), true);
      const capture = JSON.parse(readFileSync(join(runDir, "C01-P01", "capture.json"), "utf8"));
      assert.equal(capture[0].hook, "userPrompt");
      assert.ok(capture.some((row) => row.hook === "afterAgentResponse"));
      assert.ok(capture.some((row) => row.hook === "subagentStop"));
      assert.ok(
        capture.some(
          (row) =>
            row.hook === "fileActivity" &&
            row.payload?.source === "sdk-scratch-snapshot" &&
            String(row.payload?.resolved_path).endsWith("hello.py"),
        ),
      );
      const assessed = assessQuestionCapture(join(runDir, "C01-P01"), "C01-P01");
      assert.equal(assessed.capture_complete, true);
      assert.equal(assessed.completion_path, "native");
      assert.equal(assessed.duration_ms, 42);
      assert.equal(assessed.usage.total_tokens, 33);
      assert.equal(assessed.cost.charged_cents, 5);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("creates a no-repo cloud agent and harvests artifacts into locked scratch", async () => {
    const { root, runDir, runRel } = createTempWorkspace();
    try {
      mkdirSync(join(runDir, "C01-P02"), { recursive: true });
      writeFileSync(join(runDir, "C01-P02", "prompt.txt"), "Write a hello-world function.", "utf8");
      const summary = await runSdkEvalUnit({
        repoRoot: root,
        runDir,
        promptId: "C01-P02",
        model: "composer-2.5-fast",
        runtime: "cloud",
        agentFactory: stubAgentFactory({
          expectCloud: true,
          artifacts: [{ path: "out.txt", body: "cloud file" }],
          billed: {
            usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 },
            cost: { chargedCents: 7, rawCostCents: 9 },
            runs: [
              {
                runId: "run-stub",
                usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 },
                cost: { chargedCents: 7, rawCostCents: 9 },
              },
            ],
          },
        }),
      });
      assert.equal(summary.ok, true);
      assert.equal(summary.runtime, "sdk-cloud");
      assert.equal(summary.scratch, `${runRel}/C01-P02/scratch`);
      assert.equal(readFileSync(join(runDir, "C01-P02", "scratch", "out.txt"), "utf8"), "cloud file");
      assert.equal(existsSync(join(runDir, "C01-P02", "scratch", "events.jsonl")), false);
      const assessed = assessQuestionCapture(join(runDir, "C01-P02"), "C01-P02");
      assert.equal(assessed.duration_ms, 42);
      assert.equal(assessed.usage.total_tokens, 100);
      assert.equal(assessed.cost.charged_cents, 7);
      assert.equal(assessed.cost.raw_cost_cents, 9);
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("sdk runtime helpers", () => {
  it("normalizes cloud aliases and builds no-repo create options", () => {
    assert.equal(normalizeEvalRuntime("cloud"), "sdk-cloud");
    assert.equal(normalizeEvalRuntime("sdk-local"), "sdk");
    const cloud = buildAgentCreateOptions({
      apiKey: "k",
      model: "composer-2.5-fast",
      runtime: "sdk-cloud",
      scratchAbs: "/tmp/scratch",
    });
    assert.deepEqual(cloud.cloud, { repos: [] });
    assert.equal(cloud.local, undefined);
    const parsed = parseSdkEvalArgs([
      "node",
      "run-sdk-eval.mjs",
      "--run-dir",
      "prompt-suites/output/out-x",
      "--id",
      "C01-P01",
      "--model",
      "composer-2.5-fast",
      "--runtime",
      "cloud",
    ]);
    assert.equal(parsed.runtime, "sdk-cloud");
  });

  it("writes listed cloud artifacts under scratch and skips parent paths", async () => {
    const { root, runDir } = createTempWorkspace();
    try {
      const scratch = join(runDir, "C01-P01", "scratch");
      mkdirSync(scratch, { recursive: true });
      const written = await harvestCloudArtifacts(
        {
          listArtifacts: async () => [
            { path: "nested/out.txt" },
            { path: "../escape.txt" },
            { path: "/abs.txt" },
          ],
          downloadArtifact: async (path) => `body:${path}`,
        },
        scratch,
      );
      assert.deepEqual(written, ["nested/out.txt", "abs.txt"]);
      assert.equal(readFileSync(join(scratch, "nested", "out.txt"), "utf8"), "body:nested/out.txt");
      assert.equal(existsSync(join(scratch, "escape.txt")), false);
      assert.equal(existsSync(join(runDir, "escape.txt")), false);
    } finally {
      cleanupWorkspace(root);
    }
  });
});

describe("run-sdk-batch", () => {
  it("parses unit tokens and serializes the same id", async () => {
    assert.deepEqual(parseUnitToken("C01-P01:1:2"), { id: "C01-P01", variant: 1, repeat: 2 });
    const seen = [];
    const results = await runLockedIdPool(
      [
        { id: "C01-P01", variant: 0, repeat: 1 },
        { id: "C01-P01", variant: 0, repeat: 2 },
        { id: "C01-P02", variant: 0, repeat: 1 },
      ],
      4,
      async (unit) => {
        seen.push(unit.id);
        return unit;
      },
    );
    assert.equal(results.length, 3);
    const firstP01 = seen.indexOf("C01-P01");
    const secondP01 = seen.lastIndexOf("C01-P01");
    assert.ok(secondP01 > firstP01);
  });

  it("runs a stubbed batch into per-id scratch dirs", async () => {
    const { root, runDir } = createTempWorkspace();
    try {
      mkdirSync(join(runDir, "C01-P02"), { recursive: true });
      writeFileSync(join(runDir, "C01-P01", "prompt.txt"), "Prompt A", "utf8");
      writeFileSync(join(runDir, "C01-P02", "prompt.txt"), "Prompt B", "utf8");
      const payload = await runSdkBatch(
        {
          repoRoot: root,
          runDir,
          model: "composer-2.5-fast",
          parallelLimit: 2,
          units: [
            { id: "C01-P01", variant: 0, repeat: 1 },
            { id: "C01-P02", variant: 0, repeat: 1 },
          ],
        },
        { agentFactory: stubAgentFactory() },
      );
      assert.equal(payload.ok, true);
      assert.equal(payload.count, 2);
      assert.ok(existsSync(join(runDir, "C01-P01", "scratch")));
      assert.ok(existsSync(join(runDir, "C01-P02", "scratch")));
    } finally {
      cleanupWorkspace(root);
    }
  });
});
