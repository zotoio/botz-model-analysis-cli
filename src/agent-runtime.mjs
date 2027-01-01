/**
 * Hosted / CLI / MCP agent runtime.
 *
 * Default `cloud` launches a fresh no-repo Cursor cloud VM per prompt through
 * the same `Agent.create({ cloud: { repos: [] } })` path that `@grok/agent-sdk`
 * uses internally. `@grok/agent-sdk@0.8.8` can launch no-repo cloud agents, but
 * its public `launchCloudAgent` helper requires a served agent ToolContext, and
 * Agent SDK cloud turns cannot enforce `tools: []` or skip the session preamble.
 *
 * Fallback `local` keeps the Cursor SDK sandbox: empty temp cwd, no tools, no
 * setting sources.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cursorApiKey } from "./env.mjs";

export const DEFAULT_AGENT_RUNTIME = "cloud";
export const DEFAULT_AGENT_TIMEOUT_MS = 180_000;
export const DEFAULT_AGENT_CONCURRENCY = 4;
export const RUNTIME_LABELS = {
  cloud: "Cloud agent (isolated)",
  local: "Local sandbox",
};

export class MissingInferenceKeyError extends Error {
  constructor(message = "Add a Cursor inference key in API keys & models (project → org → root).") {
    super(message);
    this.name = "MissingInferenceKeyError";
    this.code = "missing_inference_key";
    this.resolution = "add a key in settings";
  }
}

export function normalizeAgentRuntime(value, fallback = DEFAULT_AGENT_RUNTIME) {
  if (value == null || String(value).trim() === "") return fallback;
  const raw = String(value).trim().toLowerCase();
  if (raw === "cloud" || raw === "sdk-cloud") return "cloud";
  if (raw === "local" || raw === "sdk" || raw === "sdk-local") return "local";
  throw new Error("runtime must be cloud (sdk-cloud) or local (sdk)");
}

export function runtimeLabel(runtime) {
  return RUNTIME_LABELS[normalizeAgentRuntime(runtime)] || RUNTIME_LABELS.cloud;
}

export function modelSetting(model, reasoningEffort = null) {
  const id = String(model || "grok-4.7");
  const effort = reasoningEffort ? String(reasoningEffort).trim() : "";
  if (!effort) return { id };
  return { id, params: [{ id: "reasoning_effort", value: effort }] };
}

export function buildLocalAgentOptions({ apiKey, model, reasoningEffort, cwd }) {
  const options = {
    model: modelSetting(model, reasoningEffort),
    tools: [],
    local: {
      cwd,
      settingSources: [],
      sandboxOptions: { enabled: true },
    },
  };
  if (apiKey) options.apiKey = apiKey;
  return options;
}

export function buildCloudAgentOptions({ apiKey, model, reasoningEffort }) {
  // Cloud Agents API / Cursor SDK: empty repos = no-repo VM.
  // `tools` and `settingSources` are local-only and throw if combined with cloud.
  const options = {
    model: modelSetting(model, reasoningEffort),
    cloud: { repos: [] },
  };
  if (apiKey) options.apiKey = apiKey;
  return options;
}

async function loadCursorAgent() {
  const mod = await import("@cursor/sdk");
  if (!mod?.Agent) throw new Error("@cursor/sdk loaded without Agent");
  return mod.Agent;
}

async function resolveCloudApiKey(apiKey) {
  if (apiKey) return apiKey;
  try {
    const mod = await import("@grok/agent-sdk");
    if (typeof mod.resolveApiKeySync === "function") {
      const resolved = mod.resolveApiKeySync();
      const key = resolved?.apiKey || resolved?.key || (typeof resolved === "string" ? resolved : null);
      if (key) return key;
    }
  } catch {
    // Fall through to env lookup.
  }
  return cursorApiKey();
}

function withTimeout(promise, timeoutMs, label) {
  if (!timeoutMs || timeoutMs <= 0) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function withDeadline(promise, deadline, label) {
  if (deadline == null) return promise;
  const left = deadline - Date.now();
  if (left <= 0) throw new Error(`${label} timed out after 0ms`);
  return withTimeout(promise, left, label);
}

async function disposeAgent(agent, runtime, { remoteCleanup = true } = {}) {
  try {
    await agent?.[Symbol.asyncDispose]?.();
  } catch {
    // ignore dispose errors
  }
  try {
    agent?.close?.();
  } catch {
    // ignore
  }
  if (remoteCleanup && runtime === "cloud" && agent?.agentId) {
    try {
      const Agent = await loadCursorAgent();
      if (typeof Agent.archive === "function") await Agent.archive(agent.agentId);
    } catch {
      try {
        const Agent = await loadCursorAgent();
        if (typeof Agent.delete === "function") await Agent.delete(agent.agentId);
      } catch {
        // Best-effort cleanup; never log keys or prompt bodies.
      }
    }
  }
}

function resultText(result) {
  return String(result?.result ?? result?.text ?? result?.finalText ?? "");
}

/**
 * Run one isolated agent turn. Fresh agent per call; disposed afterwards.
 * `agentFactory(options)` may be injected by tests.
 */
export async function runAgentTurn({
  prompt,
  apiKey = null,
  model = "grok-4.7",
  reasoningEffort = null,
  runtime = DEFAULT_AGENT_RUNTIME,
  agentFactory = null,
  timeoutMs = DEFAULT_AGENT_TIMEOUT_MS,
} = {}) {
  const evalRuntime = normalizeAgentRuntime(runtime);
  const started = Date.now();
  const deadline = timeoutMs && timeoutMs > 0 ? started + timeoutMs : null;
  const scratch = evalRuntime === "local" ? mkdtempSync(join(tmpdir(), "model-analysis-agent-")) : null;
  let agent;
  let createPromise;
  try {
    const resolvedKey = evalRuntime === "cloud" ? await resolveCloudApiKey(apiKey) : apiKey || cursorApiKey();
    const options =
      evalRuntime === "cloud"
        ? buildCloudAgentOptions({ apiKey: resolvedKey, model, reasoningEffort })
        : buildLocalAgentOptions({ apiKey: resolvedKey, model, reasoningEffort, cwd: scratch });

    const create =
      agentFactory ??
      (async (createOptions) => {
        const Agent = await loadCursorAgent();
        return Agent.create(createOptions);
      });
    createPromise = Promise.resolve(create(options));
    agent = await withDeadline(createPromise, deadline, "agent create");
    const run = await withDeadline(Promise.resolve(agent.send(prompt)), deadline, "agent send");
    const result =
      typeof run?.wait === "function"
        ? await withDeadline(run.wait(), deadline, "agent wait")
        : run;
    if (result?.status && result.status !== "finished" && result.status !== "success") {
      throw new Error(`agent ${result.status}`);
    }
    return {
      text: resultText(result),
      agentId: agent?.agentId ?? result?.agentId ?? run?.agentId ?? null,
      durationMs: result?.durationMs ?? Date.now() - started,
      runtime: evalRuntime,
      status: result?.status ?? "finished",
    };
  } catch (error) {
    if (!agent && createPromise) {
      createPromise
        .then((late) => disposeAgent(late, evalRuntime, { remoteCleanup: !agentFactory }))
        .catch(() => {});
    }
    throw error;
  } finally {
    await disposeAgent(agent, evalRuntime, { remoteCleanup: !agentFactory });
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

export async function mapPool(items, limit, worker) {
  const list = Array.isArray(items) ? items : [];
  const concurrency = Math.max(1, Number(limit) || DEFAULT_AGENT_CONCURRENCY);
  const out = new Array(list.length);
  let next = 0;
  async function run() {
    while (next < list.length) {
      const index = next;
      next += 1;
      out[index] = await worker(list[index], index);
    }
  }
  const n = Math.min(concurrency, Math.max(1, list.length));
  await Promise.all(Array.from({ length: list.length ? n : 0 }, () => run()));
  return out;
}
