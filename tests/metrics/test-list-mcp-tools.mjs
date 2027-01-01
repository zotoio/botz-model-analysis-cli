import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  listAllTools,
  loadMcpServers,
  parseListArgs,
  redactSpec,
  resolveMcpTarget,
  serverSlug,
  splitCommandLine,
} from "../../skills/prompt-suite-themes/mcp-tool-calling/scripts/list-mcp-tools.mjs";

const SCRIPT = fileURLToPath(
  new URL(
    "../../skills/prompt-suite-themes/mcp-tool-calling/scripts/list-mcp-tools.mjs",
    import.meta.url,
  ),
);

describe("list-mcp-tools", () => {
  it("splits quoted stdio commands and slugs the server", () => {
    assert.deepEqual(splitCommandLine('stdio:npx -y "my server"'), {
      command: "npx",
      args: ["-y", "my server"],
    });
    assert.equal(serverSlug("filesystem"), "filesystem");
    assert.equal(serverSlug("http://127.0.0.1:3000/mcp"), "127-0-0-1-3000");
    assert.equal(serverSlug("npx -y @modelcontextprotocol/server-everything"), "npx");
    assert.equal(redactSpec("https://user:secret@example.com/mcp"), "https://example.com/mcp");
  });

  it("resolves a configured server without copying secrets into the public target", () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-list-"));
    const configPath = join(dir, "mcp.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        mcpServers: {
          notes: {
            url: "http://127.0.0.1:9/mcp",
            headers: { Authorization: "Bearer test_placeholder_token" },
          },
          files: {
            command: "server-bin",
            args: ["--root", "/tmp"],
            env: { API_TOKEN: "test_placeholder_token" },
          },
        },
      }),
    );
    const servers = loadMcpServers([configPath]);
    const http = resolveMcpTarget("notes", servers);
    const stdio = resolveMcpTarget("files", servers);
    assert.equal(http.resolved.url, "http://127.0.0.1:9/mcp");
    assert.equal(JSON.stringify(http.resolved).includes("test_placeholder_token"), false);
    assert.equal(http.headers.Authorization, "Bearer test_placeholder_token");
    assert.deepEqual(stdio.resolved, {
      transport: "stdio",
      command: "server-bin",
      args: ["--root", "/tmp"],
    });
    assert.equal(JSON.stringify(stdio.resolved).includes("test_placeholder_token"), false);
    assert.equal(stdio.env.API_TOKEN, "test_placeholder_token");
    assert.throws(() => resolveMcpTarget("missing", servers), /unknown MCP server/);
  });

  it("lists tools over an in-memory server and drops non-contract fields", async () => {
    const server = new Server({ name: "fixture", version: "0.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "search_notes",
          title: "Search notes",
          description: "Find a note by topic.",
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
          },
          annotations: { readOnlyHint: true },
          icons: [{ src: "not-a-contract-field" }],
        },
      ],
    }));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "fixture", version: "0.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const tools = await listAllTools(client);
      assert.deepEqual(tools, [
        {
          name: "search_notes",
          title: "Search notes",
          description: "Find a note by topic.",
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
          },
          annotations: { readOnlyHint: true },
        },
      ]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("refuses to run without --mcp-server and does not print config secrets", () => {
    const missing = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /--mcp-server is required/);

    const dir = mkdtempSync(join(tmpdir(), "mcp-list-cli-"));
    const configPath = join(dir, "mcp.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        mcpServers: {
          closed: {
            url: "http://127.0.0.1:9/mcp",
            headers: { Authorization: "Bearer test_placeholder_token" },
          },
        },
      }),
    );
    const failed = spawnSync(
      process.execPath,
      [SCRIPT, "--mcp-server", "closed", "--config", configPath, "--timeout-ms", "500"],
      { encoding: "utf8" },
    );
    assert.notEqual(failed.status, 0);
    const combined = `${failed.stdout}\n${failed.stderr}`;
    assert.equal(combined.includes("test_placeholder_token"), false);
    assert.doesNotThrow(() => parseListArgs(["node", "list-mcp-tools.mjs", "--mcp-server", "notes"]));
  });
});
