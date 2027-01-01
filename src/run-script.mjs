import { spawnSync } from "node:child_process";
import { spawnFailureMessage } from "./spawn-result.mjs";

export function runNode(script, args = [], { cwd, env } = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
    error: result.error ? spawnFailureMessage(result, "node command failed", process.execPath) : null,
  };
}

export function runPython(script, args = [], { cwd, env } = {}) {
  const result = spawnSync("python3", [script, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
    error: result.error ? spawnFailureMessage(result, "python3 failed", "python3") : null,
  };
}
