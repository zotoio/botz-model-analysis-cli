import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  batchUnits,
  expandDispatchUnits,
  remainingUnits,
  expectedAttemptsForId,
  buildDispatchPlan,
} from "../../skills/prompt-suite-executor/scripts/expand-dispatch-units.mjs";
import {
  createTempWorkspace,
  writeQuestionCapture,
  cleanupWorkspace,
  record,
} from "./helpers/fixture.mjs";

const COMPLETE_STOP = {
  transcript:
    '{"role":"assistant","message":{"content":[{"type":"text","text":"Complete answer with enough substance for scoring purposes."}]}}\n',
};

describe("expand-dispatch-units", () => {
  it("expands ids × variants × repeats and never repeats an id in a batch", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      mkdirSync(join(runDir, "C01-P01"), { recursive: true });
      writeFileSync(join(runDir, "C01-P01", "prompt.txt"), "p");
      writeFileSync(join(runDir, "C01-P01", "variant-1.txt"), "v1");
      mkdirSync(join(runDir, "C01-P02"), { recursive: true });
      writeFileSync(join(runDir, "C01-P02", "prompt.txt"), "p2");

      const units = expandDispatchUnits({
        ids: ["C01-P01", "C01-P02"],
        runDir,
        repeats: 2,
        includeVariants: true,
      });
      assert.deepEqual(
        units.map((u) => `${u.id}:${u.variant}:${u.repeat}`),
        [
          "C01-P01:0:1",
          "C01-P01:0:2",
          "C01-P01:1:1",
          "C01-P01:1:2",
          "C01-P02:0:1",
          "C01-P02:0:2",
        ],
      );
      assert.equal(expectedAttemptsForId(runDir, "C01-P01", { repeats: 2, includeVariants: true }), 4);
      assert.equal(expectedAttemptsForId(runDir, "C01-P02", { repeats: 2, includeVariants: true }), 2);

      const batches = batchUnits(units, 4);
      for (const batch of batches) {
        const ids = batch.map((u) => u.id);
        assert.equal(ids.length, new Set(ids).size);
        assert.ok(batch.length <= 4);
      }
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("--remaining skips units already covered by complete_attempts", () => {
    const { root, runDir } = createTempWorkspace();
    try {
      writeQuestionCapture(runDir, "C01-P01", [
        record("userPrompt", { text: "p1" }),
        record("subagentStop", COMPLETE_STOP),
      ]);
      writeFileSync(join(runDir, "run-manifest.json"), JSON.stringify({ repeats: 2, include_variants: false }));

      const built = buildDispatchPlan({
        repoRoot: root,
        runDir,
        ids: ["C01-P01"],
        remaining: true,
        parallelLimit: 4,
        includeVariants: false,
      });
      assert.equal(built.ok, true, built.errors?.join("\n"));
      assert.deepEqual(built.plan.units, [{ id: "C01-P01", variant: 0, repeat: 2 }]);
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("remainingUnits slices from complete_attempts", () => {
    const units = [
      { id: "C01-P01", variant: 0, repeat: 1 },
      { id: "C01-P01", variant: 0, repeat: 2 },
      { id: "C01-P01", variant: 0, repeat: 3 },
    ];
    assert.deepEqual(remainingUnits(units, { "C01-P01": { complete_attempts: 1 } }), [
      { id: "C01-P01", variant: 0, repeat: 2 },
      { id: "C01-P01", variant: 0, repeat: 3 },
    ]);
  });
});
