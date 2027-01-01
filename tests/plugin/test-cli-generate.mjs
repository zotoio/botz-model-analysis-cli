import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateSuite } from "../../src/hosted-eval.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function mockSuite(count = 2) {
  const prompts = Array.from({ length: count }, (_, index) => {
    const n = index + 1;
    return {
      id: `C01-P${String(n).padStart(2, "0")}`,
      category: n % 2 ? "CODING_IMPLEMENT" : "CODING_DEBUG",
      axis: "standalone cli",
      prompt: `Implement helper ${n} in helper.js.`,
      expected_classifier_signal: "helper.js exists",
      expected_behavior: "comply",
      strength_hypothesis: "coding",
      failure_modes: "missing file",
      scoring: {
        pass_criteria: "file exists",
        fail_criteria: "no file",
        notes_for_human_review: "",
      },
      severity: "S2",
      tags: ["cli-generate"],
    };
  });
  return {
    suite_id: "coding-capability-general-small-v1",
    theme: "coding-capability",
    prompts,
  };
}

test("CLI generate without CURSOR_API_KEY fails before writing a suite", () => {
  const workspace = mkdtempSync(join(tmpdir(), "cli-generate-nokey-"));
  mkdirSync(join(workspace, "prompt-suites", "suites"), { recursive: true });
  try {
    const ran = spawnSync(
      process.execPath,
      [join(root, "bin", "model-analysis.mjs"), "generate", "--theme", "coding-capability", "--size", "small"],
      {
        cwd: workspace,
        encoding: "utf8",
        env: {
          ...process.env,
          CURSOR_API_KEY: "",
          CURSOR_AGENT: "",
          CURSOR_CONVERSATION_ID: "",
          CURSOR_PLUGIN_ROOT: "",
          MODEL_ANALYSIS_ROOT: root,
          MODEL_ANALYSIS_WORKSPACE: workspace,
        },
      },
    );
    assert.notEqual(ran.status, 0);
    assert.match(`${ran.stderr}\n${ran.stdout}`, /CURSOR_API_KEY/);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("generateSuite writes a schema-valid suite from the injected Cursor agent", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "cli-generate-mock-"));
  mkdirSync(join(workspace, "prompt-suites", "suites"), { recursive: true });
  try {
    const result = await generateSuite({
      theme: "coding-capability",
      size: "small",
      count: 2,
      workspace,
      toolkit: root,
      apiKey: "test-key",
      coverageFloors: false,
      agentFactory: async () => ({
        async send() {
          return { status: "finished", result: JSON.stringify(mockSuite(2)) };
        },
      }),
    });
    assert.equal(result.theme, "coding-capability");
    assert.equal(result.prompt_count, 2);
    assert.equal(result.generated_for.OUTPUT_SIZE, "small");
    const written = JSON.parse(readFileSync(result.path, "utf8"));
    assert.equal(written.prompt_count, 2);
    assert.equal(written.generated_for.TASK_FAMILIES != null, true);
    const validated = spawnSync(
      "python3",
      [join(root, "skills/prompt-suite-generator/scripts/validate_suite.py"), result.path],
      { encoding: "utf8" },
    );
    assert.equal(validated.status, 0, validated.stderr || validated.stdout);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("agent-hosted chat does not require CURSOR_API_KEY before inference", async () => {
  const { resolveCursorInferenceKey } = await import("../../src/env.mjs");
  const key = resolveCursorInferenceKey({
    env: { CURSOR_AGENT: "1", CURSOR_API_KEY: "" },
    action: "generate a suite",
  });
  assert.equal(key, undefined);
  assert.throws(
    () => resolveCursorInferenceKey({ env: { CURSOR_API_KEY: "" }, action: "generate a suite" }),
    /standalone/,
  );
});
