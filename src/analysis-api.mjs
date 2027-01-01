import { readFileSync } from "node:fs";
import { loadThemePack } from "./catalog.mjs";
import { defaultSite, siteFetch } from "./oauth-client.mjs";

function encodePathSegment(id) {
  return encodeURIComponent(String(id || "").trim());
}

export function readJsonFile(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export async function listThemesHosted({ site = defaultSite() } = {}) {
  return siteFetch("/api/themes", { site });
}

/** POST /api/themes — hosted theme pack creation (model-analysis-tools). */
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
  const body = { name: themeName, force: Boolean(force) };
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

export async function fetchLibrary({ site = defaultSite() } = {}) {
  return siteFetch("/api/library", { site });
}

export async function fetchLibrarySuite({ suiteId, site = defaultSite() } = {}) {
  const id = String(suiteId || "").trim();
  if (!id) throw new Error("library show requires a suite id");
  return siteFetch(`/api/library/suites/${encodePathSegment(id)}`, { site });
}

export async function generateHosted({
  theme,
  count,
  domainFocus,
  model,
  runtime,
  reasoningEffort,
  site = defaultSite(),
} = {}) {
  const body = {
    theme: theme || "classifier-safety",
    count: count ? Number(count) : undefined,
    domain_focus: domainFocus || undefined,
    model: model || undefined,
    runtime: runtime || undefined,
    reasoning_effort: reasoningEffort || undefined,
  };
  return siteFetch("/api/generate", { site, method: "POST", body });
}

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

export async function evalHosted({
  results,
  suite = null,
  dryRun = true,
  write = false,
  maxCalls = 10,
  engineId = null,
  judgeModel = null,
  site = defaultSite(),
} = {}) {
  const body = {
    results,
    suite: suite || undefined,
    dry_run: dryRun,
    write: Boolean(write),
    max_calls: maxCalls,
    engine_id: engineId || undefined,
    judge_model: judgeModel || undefined,
  };
  return siteFetch("/api/jev", { site, method: "POST", body });
}