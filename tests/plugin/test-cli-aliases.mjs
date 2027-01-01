import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("CLI --help documents run alias for execute", () => {
  const ran = spawnSync(process.execPath, [join(root, "bin", "botz-analysis.mjs"), "--help"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stderr, /run\s+\(alias for execute\)/);
});

test("botz analysis invocation name in help when BOTZ_PLUGIN=analysis", () => {
  const ran = spawnSync(process.execPath, [join(root, "bin", "botz-analysis.mjs"), "--help"], {
    cwd: root,
    env: { ...process.env, BOTZ_PLUGIN: "analysis" },
    encoding: "utf8",
  });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stderr, /botz analysis themes/);
});