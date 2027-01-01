import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadThemePack } from "./catalog.mjs";
import { DEFAULT_RUNNER_MODEL, runnerEffortFor } from "./defaults.mjs";
import { executeSuite } from "./hosted-eval.mjs";
import { defaultSite, siteFetch } from "./oauth-client.mjs";

function encodePathSegment(id) {
  return encodeURIComponent(String(id || "").trim());
}

/** POST /api/themes — requires model-analysis-tools with theme-create API (in progress on PR #22+). */
export async function createThemeHosted({
  name,
  spec = null,
  model,
  runtime,
  reasoningEffort = null,
  force = false,
  site = defaultSite(),
} = {}) {
  const themeName = String(name || "").trim();
  if (!themeName) throw new Error("--name is required for themes create");
  const body = {
    name: themeName,
    force: Boolean(force),
  };
  if (spec && typeof spec === "object") body.spec = spec;
  if (model) body.model = model;
  if (runtime) body.runtime = runtime;
  if (reasoningEffort) body.reasoning_effort = reasoningEffort;
  return siteFetch("/api/themes", { site, method: "POST", body });
}

export async function showThemeHosted({ id, site = defaultSite() } = {}) {
  const themeId = String(id || "").trim();
  if (!themeId) throw new Error("themes show requires a theme id");
  try {
    return await siteFetch(`/api/themes/${encodePathSegment(themeId)}`, { site });
  } catch (error) {
    if (!/HTTP 404|not found/i.test(String(error.message || error))) throw error;
    return loadThemePack(themeId);
  }
}

export async function listThemesHosted({ site = defaultSite() } = {}) {
  return siteFetch("/api/themes", { site });
}

export async function fetchLibrary({ site = defaultSite() } = {}) {
  return siteFetch("/api/library", { site });
}

export async function fetchLibrarySuite({ suiteId, site = defaultSite() } = {}) {
  const id = String(suiteId || "").trim();
  if (!id) throw new Error("library show requires a suite id");
  return siteFetch(`/api/library/suites/${encodePathSegment(id)}`, { site });
}

/**
 * POST /api/execute (PR #22 multi-model). Judge / engine overrides are enforced admin-only on the server.
 */
export async function executeHosted({
  suite,
  models = [],
  model = null,
  limit = 4,
  runtime = null,
  reasoningEffort = null,
  judgeModel = null,
  evalEngine = null,
  skipJudge = false,
  maxCalls = 10,
  site = defaultSite(),
} = {}) {
  const body = {
    suite,
    limit: Number(limit) || 4,
    skip_judge: Boolean(skipJudge),
    max_calls: Number(maxCalls) || 10,
  };
  const list = Array.isArray(models) ? models.filter(Boolean) : [];
  if (list.length) body.models = list;
  else if (model) body.model = model;
  if (runtime) body.runtime = runtime;
  if (reasoningEffort) body.reasoning_effort = reasoningEffort;
  if (judgeModel) body.judge_model = judgeModel;
  if (evalEngine) body.eval_engine = evalEngine;
  return siteFetch("/api/execute", { site, method: "POST", body });
}

export function readJsonFile(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export async function executeSuiteLocalMulti({
  suite,
  models,
  limit = 4,
  runtime,
  reasoningEffort = null,
  runGroupId = null,
  env = process.env,
} = {}) {
  const group = runGroupId || `run_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const runnerDefault = env.MODEL_ANALYSIS_EVAL_MODEL || DEFAULT_RUNNER_MODEL;
  const requested =
    Array.isArray(models) && models.length ? models : [runnerDefault];
  const unique = [...new Set(requested.map((m) => String(m || "").trim()).filter(Boolean))].slice(0, 6);
  const runs = [];
  for (const model of unique) {
    const effort =
      reasoningEffort || runnerEffortFor(model, env.MODEL_ANALYSIS_REASONING_EFFORT || null);
    runs.push(
      await executeSuite({
        suite,
        model,
        reasoningEffort: effort,
        runGroupId: group,
        limit,
        runtime,
      }),
    );
  }
  return { runGroupId: group, runs, models: unique, ...runs[0] };
}