const SECRET_ENV_KEYS = [
  "CURSOR_API_KEY",
  "GROK_BUILD_API_KEY",
  "TYPESAFE_API_KEY",
  "JEV_API_KEY",
  "ANALYSIS_API_KEY",
  "ANALYSIS_SESSION_SECRET",
  "GITHUB_CLIENT_" + "SECRET",
];

export function spawnFailureMessage(ran, fallback, command = null) {
  if (ran?.error) {
    const code = ran.error.code || "";
    const missing = command || ran.error.path || "command";
    if (code === "ENOENT") return `${missing} not found`;
    return String(ran.error.message || ran.error);
  }
  const output = [ran?.stderr, ran?.stdout]
    .map((part) => String(part || "").trim())
    .filter(Boolean)
    .join("\n");
  return output || fallback;
}

export function redactSecrets(text, env = process.env, extraSecrets = []) {
  let out = String(text || "");
  const values = [
    ...SECRET_ENV_KEYS.map((key) => String(env[key] || "").trim()),
    ...extraSecrets.map((value) => String(value || "").trim()),
  ];
  for (const value of values) {
    if (value.length >= 6) out = out.split(value).join("[redacted]");
  }
  return out
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, "Bearer [redacted]")
    .replace(/\b(sk-|xai-|ghp_|github_pat_)[A-Za-z0-9._\-]+/g, "[redacted]");
}
