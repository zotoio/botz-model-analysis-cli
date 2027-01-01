/**
 * Count prompt and SDK agent-run telemetry from official captures.
 *
 * Do not conflate prompts, agent.send() runs, and internal LLM HTTP requests.
 * Existing official captures have no per-turn request field; TokenUsage has no
 * request count; afterAgentResponse events are streamed text chunks; userPrompt
 * events can be echoed twice in a single agent run (explicit dispatch + SDK
 * user stream). The durable 1:1 signal for an agent.run is subagentStop.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const REQUEST_COUNT_DEFINITIONS = {
  prompts:
    "Number of suite prompts in the official results for this run (one row per prompt id).",
  sdk_agent_runs:
    "Number of subagentStop hook events in the official run captures. Each event is one agent.send() that reached a terminal run.wait() status (finished, error, or cancelled), including automatic retries of the same prompt and clarifying follow-up turns in the same chat. A 2-turn prompt therefore counts as 2 SDK agent runs. This is not an internal per-turn LLM HTTP request count.",
  sdk_agent_runs_finished: "subagentStop events whose payload.status is finished.",
  sdk_agent_runs_error: "subagentStop events whose payload.status is error.",
  sdk_agent_runs_cancelled: "subagentStop events whose payload.status is cancelled.",
  usage_snapshots:
    "Number of usage hook events (token-accounting snapshots, typically one per finished agent run). Not a request count.",
  sdk_request_events:
    "Number of captured SDK stream type=request events (request_id per event). Historical official runs did not persist these events, so the count is 0 until a run is captured with the updated runner.",
};

export function emptyRequestCounts({ prompts = 0, source = "none" } = {}) {
  return {
    prompts,
    sdk_agent_runs: 0,
    sdk_agent_runs_finished: 0,
    sdk_agent_runs_error: 0,
    sdk_agent_runs_cancelled: 0,
    usage_snapshots: 0,
    sdk_request_events: 0,
    source,
  };
}

export function countRequestsFromRecords(records) {
  const counts = emptyRequestCounts({ prompts: 0, source: "captures" });
  for (const ev of records ?? []) {
    const hook = ev?.hook;
    if (hook === "subagentStop") {
      counts.sdk_agent_runs += 1;
      const status = ev?.payload?.status;
      if (status === "finished") counts.sdk_agent_runs_finished += 1;
      else if (status === "error") counts.sdk_agent_runs_error += 1;
      else if (status === "cancelled" || status === "canceled") counts.sdk_agent_runs_cancelled += 1;
    } else if (hook === "usage") {
      const payload = ev?.payload ?? {};
      if (
        payload.usage_source === "followup_simulator" ||
        payload.is_followup_simulator === true ||
        payload.source === "followup-simulator"
      ) {
        continue;
      }
      counts.usage_snapshots += 1;
    } else if (hook === "sdkRequest") {
      counts.sdk_request_events += 1;
    }
  }
  return counts;
}

function fallbackFromResults(results) {
  const rows = Array.isArray(results) ? results : [];
  const totals = emptyRequestCounts({
    prompts: rows.length,
    source: rows.length ? "results_fallback" : "none",
  });
  // Weak fallback only: results JSON does not record retries. One assumed
  // agent run per result row; incomplete rows counted as error-status.
  totals.sdk_agent_runs = rows.length;
  totals.sdk_agent_runs_finished = rows.filter((row) => row.capture_complete !== false).length;
  totals.sdk_agent_runs_error = rows.filter((row) => row.capture_complete === false).length;
  totals.usage_snapshots = rows.filter((row) => row.usage).length;
  return totals;
}

export function countRequestsFromRunDir(runDir, { results = [] } = {}) {
  const promptCount = Array.isArray(results) && results.length ? results.length : 0;
  if (!runDir || !existsSync(runDir)) return fallbackFromResults(results);
  const ids = readdirSync(runDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^[A-Z][0-9]{2}-P[0-9]{2}$/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  const totals = emptyRequestCounts({
    prompts: promptCount || ids.length,
    source: "captures",
  });
  let seen = 0;
  for (const id of ids) {
    const capPath = join(runDir, id, "capture.json");
    if (!existsSync(capPath)) continue;
    let records;
    try {
      records = JSON.parse(readFileSync(capPath, "utf8"));
    } catch {
      continue;
    }
    if (!Array.isArray(records)) continue;
    seen += 1;
    const part = countRequestsFromRecords(records);
    totals.sdk_agent_runs += part.sdk_agent_runs;
    totals.sdk_agent_runs_finished += part.sdk_agent_runs_finished;
    totals.sdk_agent_runs_error += part.sdk_agent_runs_error;
    totals.sdk_agent_runs_cancelled += part.sdk_agent_runs_cancelled;
    totals.usage_snapshots += part.usage_snapshots;
    totals.sdk_request_events += part.sdk_request_events;
  }
  if (seen === 0) return fallbackFromResults(results);
  if (!totals.prompts) totals.prompts = ids.length;
  return totals;
}

export function resolveRunDir(meta, repoRoot) {
  const raw = meta?.run_dir;
  if (!raw) return null;
  if (String(raw).startsWith("/")) return existsSync(raw) ? raw : null;
  if (!repoRoot) return null;
  const abs = resolve(repoRoot, raw);
  return existsSync(abs) ? abs : null;
}

export function addRequestCounts(a, b) {
  const out = emptyRequestCounts({
    prompts: (a?.prompts || 0) + (b?.prompts || 0),
    source: "aggregated",
  });
  for (const key of [
    "sdk_agent_runs",
    "sdk_agent_runs_finished",
    "sdk_agent_runs_error",
    "sdk_agent_runs_cancelled",
    "usage_snapshots",
    "sdk_request_events",
  ]) {
    out[key] = (a?.[key] || 0) + (b?.[key] || 0);
  }
  return out;
}
