import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const HOSTED_MCP = "https://analysis.botz.ai/mcp";

test("npm package ships skills, CLI, shared MCP library, and local MCP entry", () => {
  assert.equal(existsSync(join(root, "skills", "prompt-suite-executor", "SKILL.md")), true);
  assert.equal(existsSync(join(root, "bin", "botz-analysis.mjs")), true);
  assert.equal(existsSync(join(root, "bin", "model-analysis.mjs")), true);
  assert.equal(existsSync(join(root, "src", "mcp-server.mjs")), true);
  assert.equal(existsSync(join(root, "mcp", "server.mjs")), true);
  assert.equal(existsSync(join(root, "site", "server.mjs")), false);
  assert.equal(existsSync(join(root, "Dockerfile")), false);
});

test("default mcp.json points at hosted analysis MCP", () => {
  const mcp = JSON.parse(readFileSync(join(root, "mcp.json"), "utf8"));
  assert.equal(mcp.mcpServers["model-analysis"].url, HOSTED_MCP);
  const local = JSON.parse(readFileSync(join(root, "mcp.local.json"), "utf8"));
  assert.equal(local.mcpServers["model-analysis"].type, "stdio");
});

test("CLI and MCP entry points do not import each other", () => {
  const cli = readFileSync(join(root, "bin", "model-analysis.mjs"), "utf8");
  const mcpEntry = readFileSync(join(root, "mcp", "server.mjs"), "utf8");
  assert.doesNotMatch(cli, /\bfrom\s+["'].*mcp\/server\.mjs["']/);
  assert.doesNotMatch(mcpEntry, /\bfrom\s+["'].*bin\/model-analysis\.mjs["']/);
});