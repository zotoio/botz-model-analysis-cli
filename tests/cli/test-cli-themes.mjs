import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildThemeCreateBody } from "../../src/analysis-api.mjs";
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

  it("cli-main documents PR22 themes create flags", async () => {
    const { readFile } = await import("node:fs/promises");
    const { fileURLToPath } = await import("node:url");
    const source = await readFile(fileURLToPath(new URL("../../src/cli-main.mjs", import.meta.url)), "utf8");
    assert.match(source, /themes create --name <name>/);
    assert.match(source, /--domain-focus/);
    assert.match(source, /--starter capability\|safety/);
    assert.match(source, /--runtime cloud\|sdk-cloud\|local\|sdk/);
    assert.match(source, /library show/);
    assert.match(source, /--models/);
  });

  it("buildThemeCreateBody matches hosted POST /api/themes (cc58c00)", () => {
    const body = buildThemeCreateBody({
      name: "Retail",
      id: "retail-policy",
      domainFocus: "returns",
      starter: "safety",
      model: "grok-4.7",
      runtime: "cloud",
    });
    assert.equal(body.name, "Retail");
    assert.equal(body.id, "retail-policy");
    assert.equal(body.domain_focus, "returns");
    assert.equal(body.starter, "safety");
    assert.equal(body.model, "grok-4.7");
    assert.equal(body.runtime, "cloud");
    assert.equal(body.reasoning_effort, "high");
    assert.equal(body.force, false);
    assert.equal(body.spec, undefined);
  });

  it("CLI flags override spec file fields in buildThemeCreateBody", () => {
    const body = buildThemeCreateBody({
      name: "Override",
      spec: { name: "From file", id: "from-file", runtime: "local", model: "composer-2.5" },
      runtime: "cloud",
    });
    assert.equal(body.name, "Override");
    assert.equal(body.id, "from-file");
    assert.equal(body.runtime, "cloud");
    assert.equal(body.model, "composer-2.5");
  });
});