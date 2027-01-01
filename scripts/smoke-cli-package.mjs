#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import assert from "node:assert/strict";

const tarball = resolve(
  process.argv[2] ?? (() => {
    throw new Error("usage: smoke-cli-package.mjs <tarball>");
  })(),
);
const scratch = mkdtempSync(join(tmpdir(), "botz-analysis-consumer-"));
const env = { ...process.env, MODEL_ANALYSIS_WORKSPACE: scratch };
try {
  writeFileSync(join(scratch, "package.json"), '{"private":true,"type":"module"}');
  execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball], {
    cwd: scratch,
    env,
    stdio: "pipe",
    shell: process.platform === "win32",
    timeout: 180_000,
  });
  const pkgDir = join(scratch, "node_modules/@zotoio/botz-model-analysis-cli");
  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  for (const alias of ["model-analysis", "botz-analysis"]) {
    const bin = join(scratch, "node_modules/.bin", alias + (process.platform === "win32" ? ".cmd" : ""));
    const ran = spawnSync(bin, ["--help"], {
      cwd: scratch,
      env,
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    const helpText = `${ran.stdout || ""}${ran.stderr || ""}`;
    assert.match(helpText, /Usage:/);
  }
  const pluginEnv = { ...env, BOTZ_PLUGIN: "analysis" };
  const helpRan = spawnSync(process.execPath, [join(pkgDir, "bin/botz-analysis.mjs"), "--help"], {
    cwd: scratch,
    env: pluginEnv,
    encoding: "utf8",
  });
  const help = `${helpRan.stdout || ""}${helpRan.stderr || ""}`;
  assert.match(help, /botz analysis themes/);
  const themes = JSON.parse(
    execFileSync(process.execPath, [join(pkgDir, "bin/botz-analysis.mjs"), "themes"], {
      cwd: scratch,
      env: pluginEnv,
      encoding: "utf8",
    }),
  );
  assert.ok(themes.some((t) => t.id === "classifier-safety"));
  assert.ok(existsSync(join(pkgDir, "skills/prompt-suite-themes/classifier-safety/pack.json")));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
console.log("smoke-cli-package: OK");