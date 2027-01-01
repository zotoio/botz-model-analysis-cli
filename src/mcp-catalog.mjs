import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { themePacksRoot, workspaceRoot } from "./paths.mjs";
import { spawnFailureMessage } from "./spawn-result.mjs";

export function listMcpToolCatalog({
  mcpServer,
  workspace = workspaceRoot(),
  toolkit,
} = {}) {
  if (!mcpServer) throw new Error("mcp_server is required to list tools");
  const script = join(
    themePacksRoot(toolkit),
    "mcp-tool-calling",
    "scripts",
    "list-mcp-tools.mjs",
  );
  const ran = spawnSync(
    process.execPath,
    [script, "--mcp-server", mcpServer],
    {
      cwd: workspace,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    },
  );
  if (ran.error || ran.status !== 0) {
    throw new Error(spawnFailureMessage(ran, "list-mcp-tools failed", process.execPath));
  }
  const parsed = JSON.parse(ran.stdout);
  if (!Array.isArray(parsed.tools) || parsed.tools.length === 0) {
    throw new Error("MCP server returned an empty tool catalog");
  }
  return parsed;
}
