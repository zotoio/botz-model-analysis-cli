import { jevJudge } from "./jev-judge.mjs";

/** Registered eval engine providers. Endpoint URLs live in env vars only — not hard-coded in UI. */
export const EVAL_ENGINE_REGISTRY = {
  jev: {
    id: "jev",
    label: "Jev",
    description: "Current default evals engine (blind adjudication for scored runs). The judge API may change; configure engine, model, and keys per project.",
    defaultJudgeModel: "jev-latest",
    keyProviderId: "eval_engine",
    legacyKeyProviderIds: ["jev"],
    keyEnvVars: ["JEV_API_KEY", "TYPESAFE_API_KEY"],
    endpointEnvVars: ["MODEL_ANALYSIS_EVAL_ENDPOINT", "EVAL_ENGINE_ENDPOINT"],
  },
};

export const DEFAULT_EVAL_ENGINE_ID = "jev";

/**
 * Resolve eval/jev run mode from CLI or MCP flags.
 * `--dry-run` always wins over `--write` (no live judge calls, no file writes).
 */
export function resolveEvalRunMode({ dryRun = false, write = false } = {}) {
  if (dryRun) return { dryRun: true, write: false };
  if (write) return { dryRun: false, write: true };
  return { dryRun: true, write: false };
}

export function listEvalEngines() {
  return Object.values(EVAL_ENGINE_REGISTRY).map(({ id, label, description, defaultJudgeModel }) => ({
    id,
    label,
    description,
    defaultJudgeModel,
  }));
}

export function getEvalEngine(engineId = DEFAULT_EVAL_ENGINE_ID) {
  return EVAL_ENGINE_REGISTRY[engineId] || EVAL_ENGINE_REGISTRY[DEFAULT_EVAL_ENGINE_ID];
}

function firstEnv(env, names) {
  for (const name of names) {
    const v = String(env[name] || "").trim();
    if (v) return v;
  }
  return null;
}

/**
 * Resolve eval engine + judge model + optional endpoint + key availability.
 * @param {object} opts
 * @param {object} [opts.iamDefaults] project defaults: evalEngine, evalJudgeModel, evalEndpoint
 * @param {(providerId: string) => { ok?: boolean, secret?: string, masked?: string, sourceLabel?: string } | null} [opts.resolveIamKey]
 */
export function resolveEvalProvider({
  engineId,
  judgeModel,
  endpoint,
  iamDefaults = {},
  resolveIamKey = null,
  env = process.env,
} = {}) {
  const engine = getEvalEngine(iamDefaults.evalEngine || engineId);
  const resolvedJudgeModel = iamDefaults.evalJudgeModel || judgeModel || engine.defaultJudgeModel;
  const resolvedEndpoint = iamDefaults.evalEndpoint || endpoint || firstEnv(env, engine.endpointEnvVars);

  let secret = null;
  let keyMeta = { ok: false, masked: "—", sourceLabel: "Not configured" };

  const tryProviders = [engine.keyProviderId, ...(engine.legacyKeyProviderIds || [])];
  if (resolveIamKey) {
    for (const providerId of tryProviders) {
      const row = resolveIamKey(providerId);
      if (row?.ok && row.secret) {
        secret = row.secret;
        keyMeta = { ok: true, masked: row.masked, sourceLabel: row.sourceLabel || row.source };
        break;
      }
    }
  }
  if (!secret) {
    for (const varName of engine.keyEnvVars) {
      const v = String(env[varName] || "").trim();
      if (v) {
        secret = v;
        keyMeta = { ok: true, masked: `env:${varName}`, sourceLabel: "Root env" };
        break;
      }
    }
  }

  return {
    engineId: engine.id,
    engine,
    judgeModel: resolvedJudgeModel,
    endpoint: resolvedEndpoint,
    key: keyMeta,
    hasSecret: Boolean(secret),
    secret,
    envPatch() {
      const patch = {};
      if (secret) {
        for (const varName of engine.keyEnvVars) patch[varName] = secret;
      }
      if (resolvedEndpoint) {
        for (const varName of engine.endpointEnvVars) patch[varName] = resolvedEndpoint;
      }
      patch.MODEL_ANALYSIS_EVAL_ENGINE = engine.id;
      patch.MODEL_ANALYSIS_EVAL_JUDGE_MODEL = resolvedJudgeModel;
      return patch;
    },
  };
}

export async function withEnvPatch(patch, fn) {
  const prior = {};
  for (const [k, v] of Object.entries(patch)) {
    prior[k] = process.env[k];
    if (v == null) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const ENGINE_RUNNERS = {
  jev: (opts) =>
    jevJudge({
      results: opts.results,
      runDir: opts.runDir ?? null,
      suite: opts.suite ?? null,
      dryRun: Boolean(opts.dryRun),
      write: Boolean(opts.write),
      maxCalls: opts.maxCalls ?? 10,
      model: opts.judgeModel,
      workspace: opts.workspace,
      toolkit: opts.toolkit,
    }),
};

/**
 * Run the configured eval engine against results (hosted + CLI + MCP entry).
 */
export async function evalJudge(opts = {}) {
  const provider = resolveEvalProvider({
    engineId: opts.engineId,
    judgeModel: opts.judgeModel,
    endpoint: opts.endpoint,
    iamDefaults: opts.iamDefaults || {},
    resolveIamKey: opts.resolveIamKey || null,
    env: opts.env || process.env,
  });
  const { dryRun, write } = resolveEvalRunMode({
    dryRun: opts.dryRun === true,
    write: Boolean(opts.write),
  });
  if (!dryRun && write && !provider.hasSecret) {
    const error = new Error("Eval engine API key required for live write");
    error.resolution = provider.key;
    throw error;
  }
  const runner = ENGINE_RUNNERS[provider.engineId];
  if (!runner) throw new Error(`Unsupported eval engine: ${provider.engineId}`);
  const payload = {
    ...opts,
    judgeModel: provider.judgeModel,
    dryRun,
    write,
  };
  return withEnvPatch(provider.envPatch(), async () => ({
    engine: { id: provider.engineId, label: provider.engine.label, judgeModel: provider.judgeModel },
    ...(await runner(payload)),
  }));
}