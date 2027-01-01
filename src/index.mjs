import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { analyseScripts, toolkitRoot, workspaceRoot } from "./paths.mjs";
import { listResults, listSuites, listThemePacks, resultSummary, resultSummaryFromDocument } from "./catalog.mjs";
import { runNode } from "./run-script.mjs";

export { listResults, listSuites, listThemePacks, resultSummary };
export {
  toolkitRoot,
  workspaceRoot,
  suiteRoots,
  resolveThemePackDir,
  writableThemePacksRoot,
} from "./paths.mjs";
export { analyseCursorTranscripts } from "./transcripts.mjs";
export { designScenarios, needsDesignInput, scenariosToSuitePrompts } from "./design-scenarios.mjs";
export { checkSuiteValidator, executeSuite, generateSuite, resolveSuitePath, validateSuiteFile } from "./hosted-eval.mjs";
export { redactSecrets } from "./spawn-result.mjs";
export {
  DEFAULT_AGENT_CONCURRENCY,
  DEFAULT_AGENT_RUNTIME,
  DEFAULT_AGENT_TIMEOUT_MS,
  MissingInferenceKeyError,
  normalizeAgentRuntime,
  runAgentTurn,
  runtimeLabel,
} from "./agent-runtime.mjs";
export { agentHostedChat, cursorApiKey, loadWorkspaceEnv, resolveCursorInferenceKey } from "./env.mjs";
export {
  currentAccessToken,
  defaultSite,
  login,
  logout,
  resolveBotzAuthToken,
  siteFetch,
  whoami,
} from "./oauth-client.mjs";
export {
  DEFAULT_RUNNER_EFFORT,
  DEFAULT_RUNNER_MODEL,
  runnerEffortFor,
} from "./defaults.mjs";
export {
  createThemeHosted,
  executeHosted,
  executeSuiteLocalMulti,
  fetchLibrary,
  fetchLibrarySuite,
  listThemesHosted,
  readJsonFile,
  showThemeHosted,
} from "./hosted-platform.mjs";
export { credentialStoreStatus } from "./secure-store.mjs";

function resolveResultsPath(input, workspace = workspaceRoot()) {
  if (!input) throw new Error("results path is required");
  if (existsSync(input)) return resolve(input);
  const candidate = join(workspace, "prompt-suites", "results", input);
  if (existsSync(candidate)) return candidate;
  throw new Error(`results file not found: ${input}`);
}

export function scoreResults({
  results,
  runDir = null,
  write = false,
  adjudicatorMode = null,
  workspace = workspaceRoot(),
  toolkit = toolkitRoot(),
} = {}) {
  const resultsPath = resolveResultsPath(results, workspace);
  const args = ["--results", resultsPath];
  if (runDir) args.push("--run-dir", runDir);
  if (adjudicatorMode) args.push("--adjudicator-mode", adjudicatorMode);
  if (write) args.push("--write");
  const ran = runNode(join(analyseScripts(toolkit), "aggregate-metrics.mjs"), args, {
    cwd: workspace,
  });
  if (ran.status !== 0) {
    throw new Error(ran.error || ran.stderr || ran.stdout || "aggregate-metrics failed");
  }
  let summary = resultSummary(resultsPath);
  try {
    summary = resultSummaryFromDocument(JSON.parse(ran.stdout), resultsPath);
  } catch {
    // Fall back to the on-disk summary if aggregate stdout is not JSON.
  }
  return {
    results: resultsPath,
    wrote: Boolean(write),
    summary,
    stdout: ran.stdout.trim(),
  };
}

export function compareRuns({
  results,
  allowUntrusted = false,
  allowLegacy = false,
  allowPromptSetDiff = false,
  allowRepeatMismatch = false,
  outJson = null,
  outMd = null,
  workspace = workspaceRoot(),
  toolkit = toolkitRoot(),
} = {}) {
  if (!Array.isArray(results) || results.length < 2) {
    throw new Error("compareRuns needs at least two results files");
  }
  const args = [];
  for (const item of results) {
    args.push("--results", resolveResultsPath(item, workspace));
  }
  if (allowUntrusted) args.push("--allow-untrusted");
  if (allowLegacy) args.push("--allow-legacy");
  if (allowPromptSetDiff) args.push("--allow-prompt-set-diff");
  if (allowRepeatMismatch) args.push("--allow-repeat-mismatch");
  if (outJson) args.push("--out-json", outJson);
  if (outMd) args.push("--out-md", outMd);
  const ran = runNode(join(analyseScripts(toolkit), "compare-results.mjs"), args, {
    cwd: workspace,
  });
  if (ran.status !== 0) {
    throw new Error(ran.error || ran.stderr || ran.stdout || "compare-results failed");
  }
  return {
    compared: results,
    stdout: ran.stdout.trim(),
    stderr: ran.stderr.trim(),
    outJson,
    outMd,
  };
}

export { jevJudge } from "./jev-judge.mjs";
export {
  DEFAULT_EVAL_ENGINE_ID,
  EVAL_ENGINE_REGISTRY,
  evalJudge,
  getEvalEngine,
  listEvalEngines,
  resolveEvalProvider,
} from "./eval-provider.mjs";
