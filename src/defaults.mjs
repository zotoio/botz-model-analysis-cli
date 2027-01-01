/** Defaults aligned with model-analysis-tools PR #22 (zotoio/model-analysis-tools). */
export const DEFAULT_GENERATOR_MODEL = "grok-4.7";
export const DEFAULT_REASONING_EFFORT = "high";
export const DEFAULT_RUNNER_MODEL = "grok-4.7";
export const DEFAULT_RUNNER_EFFORT = "high";
export const DEFAULT_EVAL_ENGINE_ID = "jev";

export const MODEL_CATALOG = [
  { id: "grok-4.7", label: "Grok 4.7", provider: "xai", version: "4.7", defaultEffort: "high", efforts: ["low", "medium", "high", "xhigh"] },
  { id: "composer-2.5", label: "Composer 2.5", provider: "cursor", version: "2.5", defaultEffort: "medium", efforts: ["medium"] },
  { id: "claude-opus-5-6", label: "Opus 5.6", provider: "anthropic", version: "5.6", defaultEffort: "high", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "claude-sonnet-5-6", label: "Sonnet 5.6", provider: "anthropic", version: "5.6", defaultEffort: "high", efforts: ["low", "medium", "high", "xhigh"] },
  { id: "gemini-4-neon", label: "Gemini 4 Neon", provider: "google", version: "4", defaultEffort: "high", efforts: ["low", "medium", "high", "xhigh"] },
  { id: "gpt-sol-5.6", label: "GPT Sol 5.6", provider: "openai", version: "5.6", defaultEffort: "high", efforts: ["low", "medium", "high"] },
];

export function runnerEffortFor(modelId, effort = null) {
  if (effort) return effort;
  const item = MODEL_CATALOG.find((m) => m.id === modelId);
  if (modelId === DEFAULT_RUNNER_MODEL) return DEFAULT_RUNNER_EFFORT;
  return item?.defaultEffort || null;
}