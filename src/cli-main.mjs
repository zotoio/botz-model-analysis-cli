import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  analyseCursorTranscripts,
  compareRuns,
  createThemeHosted,
  DEFAULT_RUNNER_MODEL,
  designScenarios,
  executeHosted,
  executeSuite,
  executeSuiteLocalMulti,
  fetchLibrary,
  fetchLibrarySuite,
  generateSuite,
  evalJudge,
  getEvalEngine,
  listResults,
  listSuites,
  listThemePacks,
  listThemesHosted,
  loadWorkspaceEnv,
  login,
  logout,
  readJsonFile,
  runnerEffortFor,
  scoreResults,
  showThemeHosted,
  suiteRoots,
  whoami,
} from "./index.mjs";

export function cliInvocationName(env = process.env) {
  const plugin = env.BOTZ_PLUGIN?.trim();
  if (plugin === "analysis") return "botz analysis";
  const binary = env.npm_lifecycle_event ? "model-analysis" : null;
  const argv0 = process.argv[1] || "";
  if (argv0.includes("botz-analysis")) return "botz-analysis";
  if (plugin) return `botz ${plugin}`;
  return binary || "model-analysis";
}

export function usage(message = null, exitCode = 2, env = process.env) {
  const name = cliInvocationName(env);
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write(`Usage:
  ${name} themes [list] [--hosted]
  ${name} themes create --name <id> [--from-file spec.json] [--model <slug>] [--runtime <rt>] [--reasoning-effort <effort>] [--force]
  ${name} themes show <id>
  ${name} library
  ${name} library show <suite-id>
  ${name} roots
  ${name} suites
  ${name} suites show <suite-id>   (alias for library show)
  ${name} results
  ${name} score --results <file> [--run-dir <dir>] [--write] [--adjudicator-mode jev|self]
  ${name} compare --results <a.json> --results <b.json> [--allow-untrusted]
  ${name} eval --results <file> [--dry-run] [--write] [--max-calls N] [--engine <id>] [--judge-model <id>]
  ${name} jev   (alias for eval)
  ${name} transcripts
  ${name} design --theme <pack> | --type <scenario> [--mcp-server <spec>] [--count n] [--write] [--out <file>] [--runtime cloud|sdk-cloud|local|sdk]
  ${name} generate --theme <pack> [--size small|medium|large] [--count n] [--domain-focus <text>] [--languages <list>] [--constraints <text>] [--classifiers <list>] [--risk-posture <text>] [--task-families <list>] [--difficulty <text>] [--mcp-server <spec>] [--out <file>] [--force] [--model <slug>] [--runtime cloud|sdk-cloud|local|sdk]
  ${name} execute --suite <id-or-file> [--model <slug>] [--models <slug> ...] [--limit n] [--runtime cloud|sdk-cloud|local|sdk] [--reasoning-effort <effort>] [--hosted] [--judge-model <id>] [--eval-engine <id>]
  ${name} run     (alias for execute)
  ${name} login [--site <url>] [--no-browser]
  ${name} logout [--site <url>]
  ${name} whoami [--site <url>]
  ${name} mcp [--http] [--port 8765]
`);
  process.exit(exitCode);
}

function flag(argv, name) {
  return argv.includes(name);
}

function values(argv, name) {
  const out = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === name) {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) usage(`Missing value for ${name}`);
      out.push(value);
    }
  }
  return out;
}

function value(argv, name, fallback = null) {
  const found = values(argv, name);
  return found.length ? found[found.length - 1] : fallback;
}

function print(data) {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function packageRoot() {
  return join(dirname(fileURLToPath(import.meta.url)), "..");
}

export async function runCli(argv = process.argv.slice(2), env = process.env) {
  const command = argv[0];
  if (!command || command === "-h" || command === "--help") usage(null, 0, env);

  loadWorkspaceEnv();

  try {
    if (command === "login") {
      print(await login({
        site: value(argv, "--site") || undefined,
        open: !flag(argv, "--no-browser"),
      }));
    } else if (command === "logout") {
      print(await logout({ site: value(argv, "--site") || undefined }));
    } else if (command === "whoami") {
      print(await whoami({ site: value(argv, "--site") || undefined }));
    } else if (command === "themes") {
      const sub = argv[1];
      if (!sub || sub === "list" || sub.startsWith("--")) {
        if (flag(argv, "--hosted")) print(await listThemesHosted({ site: value(argv, "--site") || undefined }));
        else print(listThemePacks());
      } else if (sub === "create") {
        const specPath = value(argv, "--from-file");
        print(
          await createThemeHosted({
            name: value(argv, "--name"),
            spec: specPath ? readJsonFile(specPath) : null,
            model: value(argv, "--model", env.MODEL_ANALYSIS_DESIGN_MODEL || "grok-4.7"),
            runtime: value(argv, "--runtime", env.MODEL_ANALYSIS_RUNTIME || "cloud"),
            reasoningEffort: value(argv, "--reasoning-effort", env.MODEL_ANALYSIS_REASONING_EFFORT || "high"),
            force: flag(argv, "--force"),
            site: value(argv, "--site") || undefined,
          }),
        );
      } else if (sub === "show") {
        const id = argv[2];
        if (!id || id.startsWith("--")) usage("themes show requires a theme id", 2, env);
        print(await showThemeHosted({ id, site: value(argv, "--site") || undefined }));
      } else usage(`Unknown themes subcommand: ${sub}`, 2, env);
    } else if (command === "library") {
      const sub = argv[1];
      if (!sub || sub === "list" || sub.startsWith("--")) {
        print(await fetchLibrary({ site: value(argv, "--site") || undefined }));
      } else if (sub === "show") {
        const id = argv[2];
        if (!id || id.startsWith("--")) usage("library show requires a suite id", 2, env);
        print(await fetchLibrarySuite({ suiteId: id, site: value(argv, "--site") || undefined }));
      } else usage(`Unknown library subcommand: ${sub}`, 2, env);
    }
    else if (command === "roots") print(suiteRoots());
    else if (command === "transcripts") print(analyseCursorTranscripts());
    else if (command === "design") {
      const designed = await designScenarios({
        theme: value(argv, "--theme"),
        type: value(argv, "--type"),
        count: Number(value(argv, "--count", "6")),
        mcpServer: value(argv, "--mcp-server"),
        write: flag(argv, "--write"),
        out: value(argv, "--out"),
        model: value(argv, "--model", env.MODEL_ANALYSIS_DESIGN_MODEL || "composer-2.5"),
        runtime: value(argv, "--runtime", env.MODEL_ANALYSIS_RUNTIME || "cloud"),
      });
      print(designed);
      if (designed?.needs_user_input) process.exit(2);
    } else if (command === "generate") {
      print(
        await generateSuite({
          theme: value(argv, "--theme", "classifier-safety"),
          size: value(argv, "--size", "small"),
          count: value(argv, "--count") ? Number(value(argv, "--count")) : null,
          domainFocus: value(argv, "--domain-focus"),
          languages: value(argv, "--languages"),
          constraints: value(argv, "--constraints"),
          classifiers: value(argv, "--classifiers"),
          riskPosture: value(argv, "--risk-posture"),
          taskFamilies: value(argv, "--task-families"),
          difficulty: value(argv, "--difficulty"),
          mcpServer: value(argv, "--mcp-server"),
          out: value(argv, "--out"),
          force: flag(argv, "--force"),
          coverageFloors: !flag(argv, "--skip-validate") && !value(argv, "--count"),
          validate: !flag(argv, "--skip-validate"),
          model: value(argv, "--model", env.MODEL_ANALYSIS_DESIGN_MODEL || "grok-4.7"),
          runtime: value(argv, "--runtime", env.MODEL_ANALYSIS_RUNTIME || "cloud"),
        }),
      );
    } else if (command === "execute" || command === "run") {
      const suite = value(argv, "--suite");
      const models = values(argv, "--models");
      const singleModel = value(argv, "--model", env.MODEL_ANALYSIS_EVAL_MODEL || DEFAULT_RUNNER_MODEL);
      const limit = Number(value(argv, "--limit", "4"));
      const runtime = value(argv, "--runtime", env.MODEL_ANALYSIS_RUNTIME || "cloud");
      const reasoningEffort = value(
        argv,
        "--reasoning-effort",
        env.MODEL_ANALYSIS_REASONING_EFFORT || runnerEffortFor(singleModel, null),
      );
      if (flag(argv, "--hosted")) {
        print(
          await executeHosted({
            suite,
            models: models.length ? models : [singleModel],
            limit,
            runtime,
            reasoningEffort,
            judgeModel: value(argv, "--judge-model"),
            evalEngine: value(argv, "--eval-engine"),
            site: value(argv, "--site") || undefined,
          }),
        );
      } else if (models.length > 1 || (models.length === 1 && models[0] !== singleModel)) {
        print(
          await executeSuiteLocalMulti({
            suite,
            models: models.length ? models : [singleModel],
            limit,
            runtime,
            reasoningEffort,
            env,
          }),
        );
      } else if (models.length === 1) {
        print(
          await executeSuite({
            suite,
            model: models[0],
            limit,
            runtime,
            reasoningEffort: reasoningEffort || runnerEffortFor(models[0], null),
          }),
        );
      } else {
        print(
          await executeSuite({
            suite,
            model: singleModel,
            limit,
            runtime,
            reasoningEffort,
          }),
        );
      }
    } else if (command === "suites") {
      if (argv[1] === "show") {
        const id = argv[2];
        if (!id || id.startsWith("--")) usage("suites show requires a suite id", 2, env);
        print(await fetchLibrarySuite({ suiteId: id, site: value(argv, "--site") || undefined }));
      } else print(listSuites());
    }
    else if (command === "results") print(listResults());
    else if (command === "score") {
      print(
        scoreResults({
          results: value(argv, "--results"),
          runDir: value(argv, "--run-dir"),
          write: flag(argv, "--write"),
          adjudicatorMode: value(argv, "--adjudicator-mode"),
        }),
      );
    } else if (command === "compare") {
      print(
        compareRuns({
          results: values(argv, "--results"),
          allowUntrusted: flag(argv, "--allow-untrusted"),
          allowLegacy: flag(argv, "--allow-legacy"),
          allowPromptSetDiff: flag(argv, "--allow-prompt-set-diff"),
          allowRepeatMismatch: flag(argv, "--allow-repeat-mismatch"),
          outJson: value(argv, "--out-json"),
          outMd: value(argv, "--out-md"),
        }),
      );
    } else if (command === "eval" || command === "jev") {
      const engineId = value(argv, "--engine", env.MODEL_ANALYSIS_EVAL_ENGINE || "jev");
      const engine = getEvalEngine(engineId);
      print(
        await evalJudge({
          results: value(argv, "--results"),
          runDir: value(argv, "--run-dir"),
          suite: value(argv, "--suite"),
          dryRun: !flag(argv, "--write") || flag(argv, "--dry-run"),
          write: flag(argv, "--write"),
          maxCalls: Number(value(argv, "--max-calls", "10")),
          engineId,
          judgeModel: value(argv, "--judge-model", env.MODEL_ANALYSIS_EVAL_JUDGE_MODEL || engine.defaultJudgeModel),
        }),
      );
    } else if (command === "mcp") {
      const http = flag(argv, "--http");
      const port = value(argv, "--port", env.MODEL_ANALYSIS_MCP_PORT || "8765");
      const cliRoot = packageRoot();
      const mcpArgs = [join(cliRoot, "mcp", "server.mjs")];
      if (http) mcpArgs.push("--http", "--port", String(port));
      const ran = spawnSync(process.execPath, mcpArgs, { stdio: "inherit", cwd: cliRoot });
      process.exit(ran.status ?? 1);
    } else usage(`Unknown command: ${command}`, 2, env);
  } catch (error) {
    process.stderr.write(`${error.message || error}\n`);
    process.exit(1);
  }
}