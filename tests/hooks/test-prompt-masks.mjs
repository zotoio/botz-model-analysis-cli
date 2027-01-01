import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, it } from "node:test";
import {
  assertMaskExamples,
  createPromptMaskRegistry,
  defaultRegistry,
  extractPromptIdFromPath,
  listRegisteredMaskIds,
  matchesCapturePath,
} from "../../hooks/prompt-masks/prompt-mask-lib.mjs";
import { cleanupWorkspace, createTempWorkspace } from "./helpers/fixture.mjs";

const extraTests = defaultRegistry
  .listRegisteredMaskIds()
  .map((id) => join(defaultRegistry.masksDir, id, "mask.test.mjs"))
  .filter((path) => existsSync(path));

await Promise.all(extraTests.map((path) => import(pathToFileURL(path).href)));

function writeMaskModule(dir, id, { needle, promptId = "C01-P01" }) {
  mkdirSync(join(dir, id), { recursive: true });
  writeFileSync(
    join(dir, id, "mask.mjs"),
    `export default {
  id: ${JSON.stringify(id)},
  match(filePath) { return String(filePath).includes(${JSON.stringify(needle)}); },
  extractPromptId(filePath) { return this.match(filePath) ? ${JSON.stringify(promptId)} : null; },
  examples: {
    accept: [{ path: ${JSON.stringify(`/tmp/${needle}/${promptId}/prompt.txt`)}, id: ${JSON.stringify(promptId)} }],
    reject: ["/tmp/other/README.md"],
  },
};
`,
    "utf8",
  );
}

describe("registered prompt masks", () => {
  it("lists the shipped masks from registry.json", () => {
    assert.deepEqual(listRegisteredMaskIds(), ["question-prompt-txt", "legacy-response-jsonl"]);
  });

  it("runs each registered mask's examples against the pack and the composed matcher", async () => {
    const masks = await defaultRegistry.loadRegisteredMasks();
    assert.equal(masks.length, 2);
    for (const mask of masks) {
      const errors = assertMaskExamples(mask);
      assert.deepEqual(errors, [], errors.join("\n"));
      for (const example of mask.examples.accept) {
        assert.equal(matchesCapturePath(example.path), true, example.path);
        assert.equal(extractPromptIdFromPath(example.path), example.id);
      }
      for (const filePath of mask.examples.reject) {
        assert.equal(mask.match(filePath), false, filePath);
      }
    }
  });
});

describe("unregistered masks stay out of the suite", () => {
  it("composes only registry ids even when extra packs exist on disk", async () => {
    const { root } = createTempWorkspace("mat-masks-");
    try {
      const masksDir = join(root, "prompt-masks");
      writeMaskModule(masksDir, "alpha-keep", { needle: "/alpha-keep/" });
      writeMaskModule(masksDir, "beta-extra", { needle: "/beta-extra/" });
      writeFileSync(
        join(masksDir, "registry.json"),
        `${JSON.stringify({ masks: ["alpha-keep"] }, null, 2)}\n`,
      );

      const registry = createPromptMaskRegistry({ masksDir });
      assert.deepEqual(registry.listRegisteredMaskIds(), ["alpha-keep"]);
      assert.deepEqual(registry.listOnDiskMaskIds(), ["alpha-keep", "beta-extra"]);

      assert.equal(await registry.matchesCapturePath("/tmp/alpha-keep/C01-P01/prompt.txt"), true);
      assert.equal(await registry.extractPromptIdFromPath("/tmp/alpha-keep/C01-P01/prompt.txt"), "C01-P01");
      assert.equal(await registry.matchesCapturePath("/tmp/beta-extra/C01-P01/prompt.txt"), false);

      const extra = await registry.loadPromptMask("beta-extra");
      assert.deepEqual(assertMaskExamples(extra), []);
      assert.equal(
        registry.listRegisteredMaskIds().includes("beta-extra"),
        false,
        "on-disk examples are not part of the registered suite",
      );
    } finally {
      cleanupWorkspace(root);
    }
  });

  it("register is idempotent and rejects invalid ids", () => {
    const { root } = createTempWorkspace("mat-masks-reg-");
    try {
      const masksDir = join(root, "prompt-masks");
      writeMaskModule(masksDir, "gamma-new", { needle: "/gamma-new/" });
      writeFileSync(join(masksDir, "registry.json"), `${JSON.stringify({ masks: [] }, null, 2)}\n`);
      const registry = createPromptMaskRegistry({ masksDir });

      const first = registry.registerMask("gamma-new");
      assert.deepEqual(first, { already: false, id: "gamma-new" });
      assert.deepEqual(registry.registerMask("gamma-new"), { already: true, id: "gamma-new" });
      assert.deepEqual(registry.listRegisteredMaskIds(), ["gamma-new"]);

      assert.throws(() => registry.registerMask("Not A Mask"), /must match/);
      assert.throws(() => registry.registerMask("missing-pack"), /mask.mjs missing/);
    } finally {
      cleanupWorkspace(root);
    }
  });
});
