import { createServer as createHttpServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import {
  analyseCursorTranscripts,
  compareRuns,
  createThemeHosted,
  evalHosted,
  evalJudge,
  resolveEvalRunMode,
  executeHosted,
  fetchLibrary,
  fetchLibrarySuite,
  generateHosted,
  listResults,
  listSuites,
  listThemePacks,
  scoreResults,
  showThemeHosted,
} from "./index.mjs";

export const MCP_SERVER_VERSION = "0.3.0";

function textResult(data) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(error) {
  return {
    isError: true,
    content: [{ type: "text", text: String(error.message || error) }],
  };
}

export function buildMcpServer({ workspace = undefined } = {}) {
  const server = new McpServer({
    name: "model-analysis",
    version: MCP_SERVER_VERSION,
  });

  server.registerTool(
    "list_theme_packs",
    {
      description: "List bundled prompt-suite theme packs (id, label, default).",
      inputSchema: {},
    },
    async () => textResult(listThemePacks()),
  );

  server.registerTool(
    "create_theme_pack",
    {
      description: "Create a theme pack on analysis.botz.ai (POST /api/themes). Requires sign-in.",
      inputSchema: {
        name: z.string(),
        id: z.string().optional(),
        description: z.string().optional(),
        domain_focus: z.string().optional(),
        categories: z.union([z.string(), z.array(z.string())]).optional(),
        classifiers: z.union([z.string(), z.array(z.string())]).optional(),
        risk_posture: z.string().optional(),
        languages: z.union([z.string(), z.array(z.string())]).optional(),
        task_families: z.string().optional(),
        difficulty: z.string().optional(),
        source_text: z.string().optional(),
        starter: z.enum(["capability", "safety"]).optional(),
        spec: z.record(z.unknown()).optional(),
        model: z.string().optional(),
        runtime: z.enum(["cloud", "sdk-cloud", "local", "sdk"]).optional(),
        reasoning_effort: z.string().optional(),
        force: z.boolean().optional(),
      },
    },
    async (args) => {
      try {
        const { domain_focus: domainFocus, risk_posture: riskPosture, task_families: taskFamilies, source_text: sourceText, reasoning_effort: reasoningEffort, ...rest } = args;
        return textResult(
          await createThemeHosted({
            ...rest,
            domainFocus,
            riskPosture,
            taskFamilies,
            sourceText,
            reasoningEffort,
          }),
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "show_theme_pack",
    {
      description: "Show a theme pack from the hosted API or local bundle.",
      inputSchema: { id: z.string() },
    },
    async ({ id }) => {
      try {
        return textResult(await showThemeHosted({ id }));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool("list_suites", { description: "List local suite JSON files.", inputSchema: {} }, async () =>
    textResult(listSuites({ workspace })),
  );

  server.registerTool(
    "get_suite_library",
    { description: "Hosted suite library (GET /api/library).", inputSchema: {} },
    async () => {
      try {
        return textResult(await fetchLibrary());
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "show_suite_library_entry",
    { description: "Hosted suite detail (GET /api/library/suites/:id).", inputSchema: { suite_id: z.string() } },
    async ({ suite_id }) => {
      try {
        return textResult(await fetchLibrarySuite({ suiteId: suite_id }));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool("list_results", { description: "List local results summaries.", inputSchema: {} }, async () =>
    textResult(listResults({ workspace })),
  );

  server.registerTool(
    "score_results",
    {
      description: "Recompute metrics on a local results JSON.",
      inputSchema: {
        results: z.string(),
        run_dir: z.string().optional(),
        write: z.boolean().optional(),
        adjudicator_mode: z.enum(["self", "independent", "human", "jev"]).optional(),
      },
    },
    async ({ results, run_dir, write, adjudicator_mode }) => {
      try {
        return textResult(
          scoreResults({
            results,
            runDir: run_dir || null,
            write: Boolean(write),
            adjudicatorMode: adjudicator_mode || null,
            workspace,
          }),
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "compare_runs",
    {
      description: "Compare two or more local results JSON files.",
      inputSchema: {
        results: z.array(z.string()).min(2),
        allow_untrusted: z.boolean().optional(),
        allow_legacy: z.boolean().optional(),
      },
    },
    async ({ results, allow_untrusted, allow_legacy }) => {
      try {
        return textResult(
          compareRuns({
            results,
            allowUntrusted: Boolean(allow_untrusted),
            allowLegacy: Boolean(allow_legacy),
            workspace,
          }),
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "analyse_transcripts",
    { description: "Summarise local Cursor transcript tool usage.", inputSchema: {} },
    async () => textResult(analyseCursorTranscripts()),
  );

  server.registerTool(
    "generate_suite",
    {
      description: "Generate a suite on analysis.botz.ai (POST /api/generate).",
      inputSchema: {
        theme: z.string().optional(),
        count: z.number().int().positive().max(12).optional(),
        domain_focus: z.string().optional(),
        model: z.string().optional(),
        runtime: z.string().optional(),
        reasoning_effort: z.string().optional(),
      },
    },
    async (args) => {
      try {
        return textResult(await generateHosted(args));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "execute_suite",
    {
      description: "Run a suite on analysis.botz.ai (POST /api/execute).",
      inputSchema: {
        suite: z.string(),
        model: z.string().optional(),
        models: z.array(z.string()).max(6).optional(),
        limit: z.number().int().positive().max(12).optional(),
        runtime: z.string().optional(),
        reasoning_effort: z.string().optional(),
        judge_model: z.string().optional(),
        eval_engine: z.string().optional(),
      },
    },
    async (args) => {
      try {
        return textResult(
          await executeHosted({
            suite: args.suite,
            models: args.models,
            model: args.model || "grok-4.7",
            limit: args.limit || 4,
            runtime: args.runtime || "cloud",
            reasoningEffort: args.reasoning_effort || null,
            judgeModel: args.judge_model || null,
            evalEngine: args.eval_engine || null,
          }),
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "jev_judge",
    {
      description: "Run headline judge on analysis.botz.ai (POST /api/jev) or omit hosted for local dry-run.",
      inputSchema: {
        results: z.string(),
        suite: z.string().optional(),
        dry_run: z.boolean().optional(),
        write: z.boolean().optional(),
        max_calls: z.number().optional(),
        hosted: z.boolean().optional(),
      },
    },
    async ({ results, suite, dry_run, write, max_calls, hosted }) => {
      try {
        const mode = resolveEvalRunMode({ dryRun: dry_run === true, write: Boolean(write) });
        if (hosted) {
          return textResult(
            await evalHosted({
              results,
              suite: suite || null,
              dryRun: mode.dryRun,
              write: mode.write,
              maxCalls: max_calls || 10,
            }),
          );
        }
        return textResult(
          await evalJudge({
            results,
            suite: suite || null,
            dryRun: mode.dryRun,
            write: mode.write,
            maxCalls: max_calls || 10,
          }),
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  return server;
}

export async function runMcpCli(argv) {
  const http = argv.includes("--http");
  const portIdx = argv.indexOf("--port");
  const port = portIdx >= 0 ? Number(argv[portIdx + 1]) || 8765 : 8765;
  const server = buildMcpServer();

  if (http) {
    const transport = new StreamableHTTPServerTransport({ path: "/mcp" });
    await server.connect(transport);
    const httpServer = createHttpServer(async (req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, name: "model-analysis" }));
        return;
      }
      await transport.handleRequest(req, res);
    });
    httpServer.listen(port, "127.0.0.1", () => {
      process.stderr.write(`model-analysis MCP HTTP on http://127.0.0.1:${port}/mcp\n`);
    });
    return;
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
}