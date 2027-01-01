import { readFileSync } from "node:fs";
import { loadThemePack } from "./catalog.mjs";
import { DEFAULT_GENERATOR_MODEL, DEFAULT_REASONING_EFFORT } from "./defaults.mjs";
import { resolveEvalRunMode } from "./eval-provider.mjs";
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

/**
 * Build POST /api/themes JSON (model-analysis-tools cc58c00 / platform-api.mjs).
 * CLI flags override fields from --from-file spec.json.
 */
export function buildThemeCreateBody({
  name = null,
  id = null,
  description = null,
  domainFocus = null,
  categories = null,
  classifiers = null,
  riskPosture = null,
  languages = null,
  taskFamilies = null,
  difficulty = null,
  sourceText = null,
  starter = null,
  model = null,
  runtime = null,
  reasoningEffort = null,
  force = false,
  spec = null,
} = {}) {
  const s = spec && typeof spec === "object" ? spec : {};
  const pick = (cliVal, ...specKeys) => {
    if (cliVal != null && cliVal !== "") return cliVal;
    for (const key of specKeys) {
      const v = s[key];
      if (v != null && v !== "") return v;
    }
    return null;
  };

  const themeName = String(pick(name, "name", "label") || "").trim();
  if (!themeName) throw new Error("--name is required for themes create");

  const body = {
    name: themeName,
    force: Boolean(force),
    model: pick(model, "model") || DEFAULT_GENERATOR_MODEL,
    runtime: pick(runtime, "runtime") || "cloud",
    reasoning_effort: pick(reasoningEffort, "reasoning_effort", "reasoningEffort") || DEFAULT_REASONING_EFFORT,
  };

  const optional = [
    ["id", pick(id, "id")],
    ["description", pick(description, "description")],
    ["domain_focus", pick(domainFocus, "domain_focus", "domainFocus")],
    ["categories", pick(categories, "categories")],
    ["classifiers", pick(classifiers, "classifiers")],
    ["risk_posture", pick(riskPosture, "risk_posture", "riskPosture")],
    ["languages", pick(languages, "languages")],
    ["task_families", pick(taskFamilies, "task_families", "taskFamilies")],
    ["difficulty", pick(difficulty, "difficulty")],
    ["source_text", pick(sourceText, "source", "source_text", "sourceText")],
    ["starter", pick(starter, "starter")],
  ];
  for (const [key, val] of optional) {
    if (val != null && val !== "") body[key] = val;
  }
  return body;
}

/** POST /api/themes — hosted theme pack creation (model-analysis-tools PR #22). */
export async function createThemeHosted(input = {}) {
  const { site = defaultSite(), ...fields } = input;
  const body = buildThemeCreateBody(fields);
  return siteFetch("/api/themes", { site, method: "POST", body });
}

export async function showThemeHosted({ id, site = defaultSite() } = {}) {
  const themeId = String(id || "").trim();
  if (!themeId) throw new Error("themes show requires a theme id");
  try {
    return await siteFetch(`/api/theme-packs/${encodePathSegment(themeId)}`, { site });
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
  const mode = resolveEvalRunMode({ dryRun: dryRun === true, write: Boolean(write) });
  const body = {
    results,
    suite: suite || undefined,
    dry_run: mode.dryRun,
    write: mode.write,
    max_calls: maxCalls,
    engine_id: engineId || undefined,
    judge_model: judgeModel || undefined,
  };
  return siteFetch("/api/jev", { site, method: "POST", body });
}