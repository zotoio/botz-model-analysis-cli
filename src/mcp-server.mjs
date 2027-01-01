import { createServer as createHttpServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import {
  analyseCursorTranscripts,
  compareRuns,
  createThemeHosted,
  designScenarios,
  executeHosted,
  executeSuite,
  executeSuiteLocalMulti,
  fetchLibrary,
  fetchLibrarySuite,
  generateSuite,
  evalJudge,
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

export function buildMcpServer({
  apiKey = null,
  runtime = null,
  workspace = undefined,
} = {}) {
  const server = new McpServer({
    name: "model-analysis",
    version: MCP_SERVER_VERSION,
  });

  server.registerTool(
    "list_theme_packs",
    {
      description: "List registered prompt-suite theme packs (id, label, default).",
      inputSchema: {},
    },
    async () => textResult(listThemePacks()),
  );

  server.registerTool(
    "create_theme_pack",
    {
      description:
        "Create a theme pack on the hosted analysis API (POST /api/themes). Requires sign-in (BOTZ_AUTH_TOKEN or model-analysis login).",
      inputSchema: {
        name: z.string().describe("Kebab-case theme pack id"),
        spec: z.record(z.unknown()).optional().describe("Optional pack.json spec object"),
        model: z.string().optional().describe("Generator model (default grok-4.7)"),
        runtime: z.string().optional(),
        reasoning_effort: z.string().optional(),
        force: z.boolean().optional(),
      },
    },
    async ({ name, spec, model, runtime, reasoning_effort, force }) => {
      try {
        return textResult(
          await createThemeHosted({
            name,
            spec: spec || null,
            model,
            runtime,
            reasoningEffort: reasoning_effort || null,
            force: Boolean(force),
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
      description: "Show a theme pack from the hosted API (GET /api/themes/:id) or local toolkit copy.",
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

  server.registerTool(
    "list_suites",
    {
      description: "List frozen prompt-suite JSON catalogs in the current workspace.",
      inputSchema: {},
    },
    async () => textResult(listSuites()),
  );

  server.registerTool(
    "get_suite_library",
    {
      description: "Fetch the hosted suite library index (GET /api/library). Requires sign-in.",
      inputSchema: {},
    },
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
    {
      description: "Suite detail from the hosted library (GET /api/library/suites/:id). Requires sign-in.",
      inputSchema: { suite_id: z.string() },
    },
    async ({ suite_id }) => {
      try {
        return textResult(await fetchLibrarySuite({ suiteId: suite_id }));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "list_results",
    {
      description:
        "List scored prompt-suite results. Returns suite identity, eval model, capture trust, and headline counts. Does not return prompt or response bodies.",
      inputSchema: {},
    },
    async () => textResult(listResults()),
  );

  server.registerTool(
    "score_results",
    {
      description:
        "Recompute summary metrics on a results JSON. Does not load gitignored prompt or response captures into the caller.",
      inputSchema: {
        results: z.string().describe("Results filename or path"),
        run_dir: z.string().optional().describe("Optional out-<run> directory"),
        write: z.boolean().optional().describe("Write the updated results JSON"),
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
      description:
        "Compare two or more trusted results JSON files that share suite_id and prompt_set_hash.",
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
          }),
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "analyse_transcripts",
    {
      description:
        "Summarise local Cursor transcript tool usage for this workspace. Returns tool counts and short user-ask snippets. Does not return full transcript bodies.",
      inputSchema: {},
    },
    async () => textResult(analyseCursorTranscripts()),
  );

  server.registerTool(
    "design_scenarios",
    {
      description:
        "Use the Cursor agent API key to design realistic scenarios for a theme pack or scenario type. Mines local Cursor transcripts when present. If theme/type or an MCP server is missing, returns needs_user_input.",
      inputSchema: {
        theme: z.string().optional().describe("Registered theme pack id"),
        type: z.string().optional().describe("Scenario type such as mcp, safety, coding, or analysis"),
        count: z.number().int().positive().max(12).optional(),
        mcp_server: z.string().optional().describe("MCP server spec when theme is mcp-tool-calling"),
        write: z.boolean().optional().describe("Write the design JSON under prompt-suites/designs"),
        runtime: z.string().optional().describe("cloud|sdk-cloud (default) or local|sdk sandbox"),
      },
    },
    async ({ theme, type, count, mcp_server, write, runtime: runtimeArg }) => {
      try {
        return textResult(
          await designScenarios({
            theme: theme || null,
            type: type || null,
            count: count || 6,
            mcpServer: mcp_server || null,
            write: Boolean(write),
            runtime: runtimeArg || runtime || "cloud",
            apiKey,
            workspace,
          }),
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "generate_suite",
    {
      description:
        "Use Cursor inference to generate a model-agnostic prompt suite for a theme pack. Returns suite identity and counts. Does not return prompt bodies.",
      inputSchema: {
        theme: z.string().optional().describe("Registered theme pack id"),
        count: z.number().int().positive().max(12).optional(),
        domain_focus: z.string().optional(),
        write: z.boolean().optional(),
        model: z.string().optional().describe("Generator model slug (default grok-4.7)"),
        runtime: z.string().optional().describe("cloud|sdk-cloud (default) or local|sdk sandbox"),
      },
    },
    async ({ theme, count, domain_focus, write, model, runtime: runtimeArg }) => {
      try {
        return textResult(
          await generateSuite({
            theme: theme || "classifier-safety",
            count: count || 6,
            domainFocus: domain_focus || null,
            write: write !== false,
            maxCount: 12,
            coverageFloors: false,
            model: model || "grok-4.7",
            runtime: runtimeArg || runtime || "cloud",
            apiKey,
            workspace,
          }),
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "execute_suite",
    {
      description:
        "Use Cursor inference to execute a frozen suite against an eval model. Writes a hosted results JSON and returns headline counts. Does not return prompt or response bodies.",
      inputSchema: {
        suite: z.string().describe("Suite id or filename"),
        model: z.string().optional().describe("Eval model slug (default grok-4.7)"),
        models: z.array(z.string()).max(6).optional().describe("Multiple models under test (hosted or local)"),
        limit: z.number().int().positive().max(12).optional(),
        runtime: z.string().optional().describe("cloud|sdk-cloud (default) or local|sdk sandbox"),
        hosted: z.boolean().optional().describe("Run via POST /api/execute on analysis.botz.ai"),
        reasoning_effort: z.string().optional(),
        judge_model: z.string().optional().describe("Admin-only on hosted runs"),
        eval_engine: z.string().optional().describe("Admin-only on hosted runs"),
      },
    },
    async ({
      suite,
      model,
      models,
      limit,
      runtime: runtimeArg,
      hosted,
      reasoning_effort,
      judge_model,
      eval_engine,
    }) => {
      try {
        const rt = runtimeArg || runtime || "cloud";
        if (hosted) {
          return textResult(
            await executeHosted({
              suite,
              models: models?.length ? models : model ? [model] : undefined,
              model: model || "grok-4.7",
              limit: limit || 4,
              runtime: rt,
              reasoningEffort: reasoning_effort || null,
              judgeModel: judge_model || null,
              evalEngine: eval_engine || null,
            }),
          );
        }
        if (models?.length > 1) {
          return textResult(
            await executeSuiteLocalMulti({
              suite,
              models,
              limit: limit || 4,
              runtime: rt,
              reasoningEffort: reasoning_effort || null,
            }),
          );
        }
        return textResult(
          await executeSuite({
            suite,
            model: model || models?.[0] || "grok-4.7",
            limit: limit || 4,
            runtime: rt,
            reasoningEffort: reasoning_effort || null,
            apiKey,
            workspace,
          }),
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  const evalJudgeSchema = {
    results: z.string(),
    run_dir: z.string().optional(),
    suite: z.string().optional(),
    dry_run: z.boolean().optional(),
    write: z.boolean().optional(),
    max_calls: z.number().int().positive().optional(),
    engine_id: z.string().optional().describe("Eval engine provider id (default: jev)"),
    judge_model: z.string().optional().describe("Judge/decision model for the engine"),
  };

  async function runEvalJudgeTool(args) {
    const dryRun = args.dry_run !== false && !args.write;
    return evalJudge({
      results: args.results,
      runDir: args.run_dir || null,
      suite: args.suite || null,
      dryRun,
      write: Boolean(args.write),
      maxCalls: args.max_calls || 10,
      engineId: args.engine_id,
      judgeModel: args.judge_model,
    });
  }

  server.registerTool(
    "eval_judge",
    {
      description:
        "Plan or run the configured evals engine against results (default engine: Jev). Defaults to dry-run. Live write needs a resolved eval engine API key (project/org/root env).",
      inputSchema: evalJudgeSchema,
    },
    async (args) => {
      try {
        return textResult(await runEvalJudgeTool(args));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "jev_judge",
    {
      description: "Alias for eval_judge (legacy name).",
      inputSchema: evalJudgeSchema,
    },
    async (args) => {
      try {
        return textResult(await runEvalJudgeTool(args));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  return server;
}

async function serveLocalMcpHttp(port) {
  const httpServer = createHttpServer(async (req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, name: "model-analysis" }));
      return;
    }
    if (req.url !== "/mcp" && req.url !== "/") {
      res.writeHead(404);
      res.end();
      return;
    }
    if (req.method === "GET") {
      res.writeHead(405, { Allow: "POST", "content-type": "application/json" });
      res.end(JSON.stringify({ error: "POST JSON-RPC to /mcp" }));
      return;
    }
    const server = buildMcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise((resolve) => httpServer.listen(port, "127.0.0.1", resolve));
  process.stderr.write(`model-analysis MCP HTTP listening on http://127.0.0.1:${port}/mcp\n`);
}

/** Start stdio or loopback HTTP MCP (local dev only — not the hosted platform). */
export async function createLocalMcpServer({ http = false, port = 8765 } = {}) {
  if (http) {
    await serveLocalMcpHttp(port);
    return;
  }
  const server = buildMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

export async function runMcpCli(argv) {
  const http = argv.includes("--http");
  const portFlag = argv.indexOf("--port");
  const port = portFlag >= 0 ? Number(argv[portFlag + 1]) : 8765;
  await createLocalMcpServer({ http, port });
}