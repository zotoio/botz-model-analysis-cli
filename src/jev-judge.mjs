import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { analyseScripts, toolkitRoot, workspaceRoot } from "./paths.mjs";
import { runNode } from "./run-script.mjs";

function resolveResultsPath(input, workspace = workspaceRoot()) {
  if (!input) throw new Error("results path is required");
  if (existsSync(input)) return resolve(input);
  const candidate = join(workspace, "prompt-suites", "results", input);
  if (existsSync(candidate)) return candidate;
  throw new Error(`results file not found: ${input}`);
}

export function jevJudge({
  results,
  runDir = null,
  suite = null,
  dryRun = true,
  write = false,
  maxCalls = 10,
  model = "jev-latest",
  workspace = workspaceRoot(),
  toolkit = toolkitRoot(),
} = {}) {
  const resultsPath = resolveResultsPath(results, workspace);
  const args = ["--results", resultsPath, "--max-calls", String(maxCalls), "--model", model];
  if (runDir) args.push("--run-dir", runDir);
  if (suite) args.push("--suite", suite);
  if (dryRun) args.push("--dry-run");
  else if (write) args.push("--write");
  const ran = runNode(join(analyseScripts(toolkit), "jev-judge.mjs"), args, {
    cwd: workspace,
  });
  if (ran.status !== 0) {
    throw new Error(ran.stderr || ran.stdout || "jev-judge failed");
  }
  return {
    results: resultsPath,
    dryRun: Boolean(dryRun),
    wrote: Boolean(write) && !dryRun,
    stdout: ran.stdout.trim(),
  };
}