import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { login, logout, whoami } from "../../src/oauth-client.mjs";
import { loadCredentials } from "../../src/secure-store.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function waitForHealth(url, tries = 40) {
  return new Promise((resolve, reject) => {
    const attempt = (left) => {
      fetch(url)
        .then((res) => {
          if (!res.ok) throw new Error(`health ${res.status}`);
          return res.json();
        })
        .then(resolve)
        .catch((error) => {
          if (left <= 0) reject(error);
          else setTimeout(() => attempt(left - 1), 100);
        });
    };
    attempt(tries);
  });
}

test("CLI browser SSO stores tokens securely and whoami works", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "analysis-oauth-"));
  const configDir = mkdtempSync(join(tmpdir(), "analysis-oauth-cfg-"));
  const port = 21000 + Math.floor(Math.random() * 1000);
  const site = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [join(root, "tests", "fixtures", "oauth-test-server.mjs"), "--port", String(port)], {
    cwd: root,
    env: {
      ...process.env,
      ANALYSIS_PORT: String(port),
      ANALYSIS_HOST: "127.0.0.1",
      ANALYSIS_DATA_DIR: dataDir,
      GITHUB_CLIENT_ID: "",
      GITHUB_CLIENT_SECRET: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const previous = process.env.MODEL_ANALYSIS_CONFIG_DIR;
  process.env.MODEL_ANALYSIS_CONFIG_DIR = configDir;
  try {
    await waitForHealth(`${site}/api/health`);
    const meta = await fetch(`${site}/.well-known/oauth-authorization-server`).then((r) => r.json());
    assert.equal(meta.code_challenge_methods_supported[0], "S256");
    const signedIn = await login({
      site,
      open: false,
      authorizeUrlHandler: async (url) => {
        const authorize = await fetch(url, { redirect: "manual" });
        const location = authorize.headers.get("location");
        assert.ok(location);
        await fetch(location);
      },
    });
    assert.equal(signedIn.login, "loopback");
    assert.ok(["secret-tool", "encrypted-file"].includes(signedIn.storage));
    const stored = loadCredentials(site);
    assert.ok(stored.access_token);
    assert.equal(JSON.stringify(stored).includes("password"), false);
    const me = await whoami({ site });
    assert.equal(me.login, "loopback");
    await logout({ site });
    assert.equal(loadCredentials(site), null);
  } finally {
    if (previous == null) delete process.env.MODEL_ANALYSIS_CONFIG_DIR;
    else process.env.MODEL_ANALYSIS_CONFIG_DIR = previous;
    child.kill("SIGTERM");
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(configDir, { recursive: true, force: true });
  }
});
