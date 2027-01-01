import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  analyseCursorTranscripts,
  compareRuns,
  createThemeHosted,
  DEFAULT_RUNNER_MODEL,
  evalHosted,
  evalJudge,
  executeHosted,
  fetchLibrary,
  fetchLibrarySuite,
  generateHosted,
  getEvalEngine,
  resolveEvalRunMode,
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
  ${name} themes [--hosted]
  ${name} themes show <id>
  ${name} themes create --name <name> [--id <id>] [--description <text>] [--domain-focus <text>] [--categories <list>] [--classifiers <list>] [--risk-posture <text>] [--languages <list>] [--task-families <list>] [--difficulty <text>] [--source <text>] [--starter capability|safety] [--from-file spec.json] [--model <slug>] [--runtime cloud|sdk-cloud|local|sdk] [--force]
  ${name} library
  ${name} library show <suite-id>
  ${name} roots
  ${name} suites
  ${name} suites show <suite-id>
  ${name} results
  ${name} score --results <file> [--run-dir <dir>] [--write] [--adjudicator-mode jev|self]
  ${name} compare --results <a.json> --results <b.json> [--allow-untrusted]
  ${name} eval --results <file> [--dry-run] [--write] [--max-calls N] [--engine <id>] [--judge-model <id>] [--hosted]
  ${name} jev   (alias for eval)
  ${name} transcripts
  ${name} generate --theme <pack> [--size small|medium|large] [--count n] [--domain-focus <text>] [--model <slug>] [--runtime cloud] [--site <url>]
  ${name} execute --suite <id> [--model <slug>] [--models <slug> ...] [--limit n] [--runtime cloud] [--reasoning-effort <effort>] [--judge-model <id>] [--eval-engine <id>] [--site <url>]
  ${name} run     (alias for execute)
  ${name} login [--site <url>] [--no-browser]
  ${name} logout [--site <url>]
  ${name} whoami [--site <url>]
  ${name} mcp [--http] [--port 8765]

Hosted generate, execute, themes create, and library commands call analysis.botz.ai (OAuth or BOTZ_AUTH_TOKEN).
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

function sizeToCount(size) {
  if (size === "small") return 6;
  if (size === "medium") return 9;
  if (size === "large") return 12;
  return 6;
}

export async function runCli(argv = process.argv.slice(2), env = process.env) {
  const command = argv[0];
  if (!command || command === "-h" || command === "--help") usage(null, 0, env);

  loadWorkspaceEnv();
  const site = () => value(argv, "--site") || undefined;

  try {
    if (command === "login") {
      print(await login({ site: site(), open: !flag(argv, "--no-browser") }));
    } else if (command === "logout") {
      print(await logout({ site: site() }));
    } else if (command === "whoami") {
      print(await whoami({ site: site() }));
    } else if (command === "themes") {
      const sub = argv[1] && !argv[1].startsWith("--") ? argv[1] : null;
      if (!sub || sub === "list") {
        if (flag(argv, "--hosted")) print(await listThemesHosted({ site: site() }));
        else print(listThemePacks());
      } else if (sub === "show") {
        const id = argv[2];
        if (!id || id.startsWith("--")) usage("themes show requires a theme id", 2, env);
        print(await showThemeHosted({ id, site: site() }));
      } else if (sub === "create") {
        const specPath = value(argv, "--from-file");
        const spec = specPath ? readJsonFile(specPath) : null;
        print(
          await createThemeHosted({
            name: value(argv, "--name", spec?.name || spec?.label),
            id: value(argv, "--id", spec?.id),
            description: value(argv, "--description", spec?.description),
            domainFocus: value(argv, "--domain-focus", spec?.domain_focus || spec?.domainFocus),
            categories: value(argv, "--categories", spec?.categories),
            classifiers: value(argv, "--classifiers", spec?.classifiers),
            riskPosture: value(argv, "--risk-posture", spec?.risk_posture || spec?.riskPosture),
            languages: value(argv, "--languages", spec?.languages),
            taskFamilies: value(argv, "--task-families", spec?.task_families || spec?.taskFamilies),
            difficulty: value(argv, "--difficulty", spec?.difficulty),
            sourceText: value(argv, "--source", spec?.source || spec?.source_text || spec?.sourceText),
            starter: value(argv, "--starter", spec?.starter),
            spec,
            model: value(argv, "--model", spec?.model || env.MODEL_ANALYSIS_DESIGN_MODEL || "grok-4.7"),
            runtime: value(argv, "--runtime", spec?.runtime || env.MODEL_ANALYSIS_RUNTIME || "cloud"),
            reasoningEffort: env.MODEL_ANALYSIS_REASONING_EFFORT || "high",
            force: flag(argv, "--force"),
            site: site(),
          }),
        );
      } else usage(`Unknown themes subcommand: ${sub}`, 2, env);
    } else if (command === "library") {
      const sub = argv[1];
      if (!sub || sub === "list" || sub.startsWith("--")) {
        print(await fetchLibrary({ site: site() }));
      } else if (sub === "show") {
        const id = argv[2];
        if (!id || id.startsWith("--")) usage("library show requires a suite id", 2, env);
        print(await fetchLibrarySuite({ suiteId: id, site: site() }));
      } else usage(`Unknown library subcommand: ${sub}`, 2, env);
    } else if (command === "roots") {
      print(suiteRoots());
    } else if (command === "transcripts") {
      print(analyseCursorTranscripts());
    } else if (command === "generate") {
      const countArg = value(argv, "--count");
      const size = value(argv, "--size", "small");
      print(
        await generateHosted({
          theme: value(argv, "--theme", "classifier-safety"),
          count: countArg ? Number(countArg) : sizeToCount(size),
          domainFocus: value(argv, "--domain-focus"),
          model: value(argv, "--model", env.MODEL_ANALYSIS_DESIGN_MODEL || "grok-4.7"),
          runtime: value(argv, "--runtime", env.MODEL_ANALYSIS_RUNTIME || "cloud"),
          reasoningEffort: value(argv, "--reasoning-effort", env.MODEL_ANALYSIS_REASONING_EFFORT || "high"),
          site: site(),
        }),
      );
    } else if (command === "execute" || command === "run") {
      const models = values(argv, "--models");
      const singleModel = value(argv, "--model", env.MODEL_ANALYSIS_EVAL_MODEL || DEFAULT_RUNNER_MODEL);
      print(
        await executeHosted({
          suite: value(argv, "--suite"),
          models: models.length ? models : [singleModel],
          limit: Number(value(argv, "--limit", "4")),
          runtime: value(argv, "--runtime", env.MODEL_ANALYSIS_RUNTIME || "cloud"),
          reasoningEffort: value(
            argv,
            "--reasoning-effort",
            env.MODEL_ANALYSIS_REASONING_EFFORT || runnerEffortFor(singleModel, null),
          ),
          judgeModel: value(argv, "--judge-model"),
          evalEngine: value(argv, "--eval-engine"),
          site: site(),
        }),
      );
    } else if (command === "suites") {
      if (argv[1] === "show") {
        const id = argv[2];
        if (!id || id.startsWith("--")) usage("suites show requires a suite id", 2, env);
        print(await fetchLibrarySuite({ suiteId: id, site: site() }));
      } else print(listSuites());
    } else if (command === "results") {
      print(listResults());
    } else if (command === "score") {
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
      const evalMode = resolveEvalRunMode({
        dryRun: flag(argv, "--dry-run"),
        write: flag(argv, "--write"),
      });
      if (flag(argv, "--hosted")) {
        print(
          await evalHosted({
            results: value(argv, "--results"),
            suite: value(argv, "--suite"),
            dryRun: evalMode.dryRun,
            write: evalMode.write,
            maxCalls: Number(value(argv, "--max-calls", "10")),
            engineId,
            judgeModel: value(argv, "--judge-model", env.MODEL_ANALYSIS_EVAL_JUDGE_MODEL || engine.defaultJudgeModel),
            site: site(),
          }),
        );
      } else {
        print(
          await evalJudge({
            results: value(argv, "--results"),
            runDir: value(argv, "--run-dir"),
            suite: value(argv, "--suite"),
            dryRun: evalMode.dryRun,
            write: evalMode.write,
            maxCalls: Number(value(argv, "--max-calls", "10")),
            engineId,
            judgeModel: value(argv, "--judge-model", env.MODEL_ANALYSIS_EVAL_JUDGE_MODEL || engine.defaultJudgeModel),
          }),
        );
      }
    } else if (command === "mcp") {
      const http = flag(argv, "--http");
      const port = value(argv, "--port", env.MODEL_ANALYSIS_MCP_PORT || "8765");
      const cliRoot = packageRoot();
      const mcpArgs = [join(cliRoot, "mcp", "run.mjs")];
      if (http) mcpArgs.push("--http", "--port", String(port));
      const ran = spawnSync(process.execPath, mcpArgs, { stdio: "inherit", cwd: cliRoot });
      process.exit(ran.status ?? 1);
    } else usage(`Unknown command: ${command}`, 2, env);
  } catch (error) {
    process.stderr.write(`${error.message || error}\n`);
    process.exit(1);
  }
}