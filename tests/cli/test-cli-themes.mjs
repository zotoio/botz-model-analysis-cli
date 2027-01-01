import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cliInvocationName } from "../../src/cli-main.mjs";
import { listThemePacks } from "../../src/catalog.mjs";
import { DEFAULT_RUNNER_MODEL, runnerEffortFor } from "../../src/defaults.mjs";

describe("cli themes / PR22 defaults", () => {
  it("uses botz analysis label when plugin env is set", () => {
    assert.equal(cliInvocationName({ BOTZ_PLUGIN: "analysis" }), "botz analysis");
  });

  it("defaults runner to Grok 4.7 high", () => {
    assert.equal(DEFAULT_RUNNER_MODEL, "grok-4.7");
    assert.equal(runnerEffortFor("grok-4.7"), "high");
  });

  it("lists bundled theme packs", () => {
    const themes = listThemePacks();
    assert.ok(themes.some((t) => t.id === "classifier-safety"));
  });

  it("cli-main documents themes create and library in source", async () => {
    const { readFile } = await import("node:fs/promises");
    const { fileURLToPath } = await import("node:url");
    const source = await readFile(fileURLToPath(new URL("../../src/cli-main.mjs", import.meta.url)), "utf8");
    assert.match(source, /themes create --name/);
    assert.match(source, /library show/);
    assert.match(source, /--models/);
  });
});