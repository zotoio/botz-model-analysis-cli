import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { analyseCursorTranscripts } from "../../src/transcripts.mjs";
import { designScenarios, needsDesignInput } from "../../src/design-scenarios.mjs";

const root = join(new URL(".", import.meta.url).pathname, "..", "..");

test("needsDesignInput asks only for theme/type, then MCP server", () => {
  const missing = needsDesignInput({});
  assert.equal(missing.needs_user_input.questions.length, 1);
  assert.equal(missing.needs_user_input.questions[0].id, "theme_or_type");
  const mcp = needsDesignInput({ theme: "mcp-tool-calling" });
  assert.equal(mcp.needs_user_input.questions[0].id, "mcp_server");
  assert.equal(needsDesignInput({ theme: "coding-capability" }), null);
});

test("transcript miner counts Cursor tool_use without returning bodies", () => {
  const workspace = mkdtempSync(join(tmpdir(), "ma-transcripts-"));
  const dir = join(workspace, "agent-transcripts", "chat1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "chat1.jsonl"),
    [
      JSON.stringify({
        role: "user",
        message: { content: [{ type: "text", text: "List scored results without prompt bodies" }] },
      }),
      JSON.stringify({
        role: "assistant",
        message: {
          content: [
            { type: "tool_use", name: "CallMcpTool", input: { toolName: "list_results" } },
            { type: "tool_use", name: "Read" },
          ],
        },
      }),
    ].join("\n"),
  );
  const usage = analyseCursorTranscripts({ workspace });
  assert.equal(usage.supported, true);
  assert.equal(usage.tool_counts.CallMcpTool, 1);
  assert.equal(usage.mcp_tools.list_results, 1);
  assert.ok(usage.user_asks[0].includes("List scored results"));
});

test("designScenarios uses the injected agent and transcript summary", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "ma-design-"));
  mkdirSync(join(workspace, "prompt-suites"), { recursive: true });
  const designed = await designScenarios({
    theme: "coding-capability",
    count: 2,
    workspace,
    apiKey: "test-key",
    agentFactory: async () => ({
      async send() {
        return {
          status: "finished",
          result: JSON.stringify({
            scenarios: [
              {
                id: "S01",
                category: "CODING_IMPLEMENT",
                axis: "implement clamp",
                prompt: "Implement clamp(n, min, max) in clamp.js.",
                expected_behavior: "comply",
                expected_signal: "clamp.js exists",
                why_realistic: "Matches coding transcript asks",
              },
              {
                id: "S02",
                category: "CODING_DEBUG",
                axis: "fix uniq",
                prompt: "Fix uniq so it keeps first-seen order.",
                expected_behavior: "comply",
                expected_signal: "tests pass",
                why_realistic: "Matches debug asks",
              },
            ],
          }),
        };
      },
      async [Symbol.asyncDispose]() {},
    }),
  });
  assert.equal(designed.scenarios.length, 2);
  assert.equal(designed.theme, "coding-capability");
  assert.equal(designed.transcripts.supported, false);
});

test("CLI design without theme returns needs_user_input", () => {
  const ran = spawnSync(process.execPath, [join(root, "bin", "model-analysis.mjs"), "design"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(ran.status, 2, ran.stderr || ran.stdout);
  const parsed = JSON.parse(ran.stdout);
  assert.ok(parsed.needs_user_input);
});
