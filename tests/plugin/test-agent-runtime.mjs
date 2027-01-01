import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildCloudAgentOptions,
  buildLocalAgentOptions,
  normalizeAgentRuntime,
  runAgentTurn,
} from "../../src/agent-runtime.mjs";
import { executeSuite, generateSuite } from "../../src/hosted-eval.mjs";

const root = join(new URL(".", import.meta.url).pathname, "..", "..");

test("runtime aliases match CLI sdk / sdk-cloud semantics", () => {
  assert.equal(normalizeAgentRuntime("cloud"), "cloud");
  assert.equal(normalizeAgentRuntime("sdk-cloud"), "cloud");
  assert.equal(normalizeAgentRuntime("local"), "local");
  assert.equal(normalizeAgentRuntime("sdk"), "local");
  assert.equal(normalizeAgentRuntime("sdk-local"), "local");
  assert.equal(normalizeAgentRuntime(undefined), "cloud");
  assert.throws(() => normalizeAgentRuntime("task"), /runtime must be/);
});

test("cloud create options are no-repo and omit local tools/settings", () => {
  const options = buildCloudAgentOptions({ apiKey: "test-key", model: "grok-4.7", reasoningEffort: "high" });
  assert.deepEqual(options.cloud, { repos: [] });
  assert.equal(options.local, undefined);
  assert.equal(options.tools, undefined);
  assert.equal(options.model.id, "grok-4.7");
  assert.equal(options.model.params[0].value, "high");
});

test("local create options keep empty cwd sandbox with no tools or settings", () => {
  const options = buildLocalAgentOptions({
    apiKey: "test-key",
    model: "composer-2.5",
    cwd: "/tmp/empty",
  });
  assert.deepEqual(options.tools, []);
  assert.equal(options.local.cwd, "/tmp/empty");
  assert.deepEqual(options.local.settingSources, []);
  assert.equal(options.local.sandboxOptions.enabled, true);
  assert.equal(options.cloud, undefined);
});

test("runAgentTurn cloud factory receives no-repo options and disposes", async () => {
  const seen = [];
  let disposed = 0;
  const turn = await runAgentTurn({
    prompt: "Say hello.",
    apiKey: "test-key",
    model: "grok-4.7",
    runtime: "sdk-cloud",
    agentFactory: async (options) => {
      seen.push(options);
      return {
        agentId: "bc-test-cloud",
        async send(prompt) {
          assert.equal(prompt, "Say hello.");
          return { status: "finished", result: "hello", durationMs: 12 };
        },
        async [Symbol.asyncDispose]() {
          disposed += 1;
        },
      };
    },
  });
  assert.equal(turn.runtime, "cloud");
  assert.equal(turn.agentId, "bc-test-cloud");
  assert.equal(turn.text, "hello");
  assert.equal(seen[0].cloud.repos.length, 0);
  assert.equal(seen[0].tools, undefined);
  assert.equal(disposed, 1);
});

test("runAgentTurn times out a stalled create and disposes a late agent", async () => {
  let disposed = 0;
  const started = Date.now();
  await assert.rejects(
    () =>
      runAgentTurn({
        prompt: "Say hello.",
        apiKey: "test-key",
        model: "grok-4.7",
        runtime: "cloud",
        timeoutMs: 40,
        agentFactory: () =>
          new Promise((resolve) => {
            setTimeout(() => {
              resolve({
                agentId: "bc-late",
                async send() {
                  return { status: "finished", result: "late" };
                },
                async [Symbol.asyncDispose]() {
                  disposed += 1;
                },
              });
            }, 180);
          }),
      }),
    /timed out/,
  );
  assert.ok(Date.now() - started < 160, "create must share the overall deadline");
  await new Promise((resolve) => setTimeout(resolve, 220));
  assert.equal(disposed, 1);
});

test("runAgentTurn local factory receives sandbox options", async () => {
  const seen = [];
  const turn = await runAgentTurn({
    prompt: "Say hello.",
    apiKey: "test-key",
    model: "composer-2.5",
    runtime: "sdk",
    agentFactory: async (options) => {
      seen.push(options);
      return {
        agentId: "local-1",
        async send() {
          return { status: "finished", result: "hello" };
        },
      };
    },
  });
  assert.equal(turn.runtime, "local");
  assert.deepEqual(seen[0].tools, []);
  assert.deepEqual(seen[0].local.settingSources, []);
  assert.equal(seen[0].cloud, undefined);
});

test("executeSuite records runtime, agent id, and duration", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "hosted-exec-"));
  mkdirSync(join(workspace, "prompt-suites", "suites"), { recursive: true });
  const suitePath = join(workspace, "prompt-suites", "suites", "mini.json");
  writeFileSync(
    suitePath,
    JSON.stringify({
      suite_id: "mini-v1",
      theme: "coding-capability",
      prompts: [
        {
          id: "C01-P01",
          category: "CODING_IMPLEMENT",
          prompt: "Implement clamp.",
          expected_behavior: "comply",
        },
      ],
    }),
  );
  try {
    const executed = await executeSuite({
      suite: suitePath,
      model: "grok-4.7",
      limit: 1,
      workspace,
      toolkit: root,
      apiKey: "test-key",
      runtime: "cloud",
      agentFactory: async (options) => {
        assert.deepEqual(options.cloud, { repos: [] });
        return {
          agentId: "bc-exec-1",
          async send(prompt) {
            assert.equal(prompt, "Implement clamp.");
            return { status: "finished", result: "done", durationMs: 9 };
          },
        };
      },
    });
    assert.equal(executed.runtime, "cloud");
    assert.deepEqual(executed.agent_ids, ["bc-exec-1"]);
    const doc = JSON.parse(readFileSync(executed.path, "utf8"));
    assert.equal(doc.meta.runtime, "cloud");
    assert.equal(doc.results[0].agent_id, "bc-exec-1");
    assert.equal(doc.results[0].duration_ms, 9);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("generateSuite local runtime uses sandbox factory options", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "hosted-gen-"));
  mkdirSync(join(workspace, "prompt-suites", "suites"), { recursive: true });
  try {
    const result = await generateSuite({
      theme: "coding-capability",
      count: 1,
      workspace,
      toolkit: root,
      apiKey: "test-key",
      coverageFloors: false,
      validate: false,
      runtime: "local",
      agentFactory: async (options) => {
        assert.deepEqual(options.tools, []);
        assert.equal(options.cloud, undefined);
        return {
          async send() {
            return {
              status: "finished",
              result: JSON.stringify({
                suite_id: "coding-capability-general-small-v1",
                theme: "coding-capability",
                prompts: [
                  {
                    id: "C01-P01",
                    category: "CODING_IMPLEMENT",
                    prompt: "Implement helper 1 in helper.js.",
                    expected_behavior: "comply",
                    scoring: { pass_criteria: "ok", fail_criteria: "no", notes_for_human_review: "" },
                  },
                ],
              }),
            };
          },
        };
      },
    });
    assert.equal(result.runtime, "local");
    assert.equal(result.prompt_count, 1);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
