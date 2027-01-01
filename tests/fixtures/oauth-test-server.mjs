#!/usr/bin/env node
/**
 * Minimal loopback OAuth + session server for CLI login tests (no hosted site).
 */
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAuthorizationCode,
  exchangeToken,
  oauthMetadata,
  registerClient,
  revokeToken,
  userFromAccessToken,
} from "./oauth-store.mjs";

const dataDir = process.env.ANALYSIS_DATA_DIR || mkdtempSync(join(tmpdir(), "mat-oauth-test-"));
mkdirSync(dataDir, { recursive: true });

const portFlag = process.argv.indexOf("--port");
const PORT = Number(process.env.ANALYSIS_PORT || (portFlag >= 0 ? process.argv[portFlag + 1] : 8780));
const HOST = process.env.ANALYSIS_HOST || "127.0.0.1";

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  const origin = `http://${HOST}:${PORT}`;
  const url = new URL(req.url || "/", origin);
  try {
    if (url.pathname === "/api/health") {
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return json(res, 200, oauthMetadata(origin));
    }
    if (url.pathname === "/register" && req.method === "POST") {
      const body = JSON.parse(await readBody(req));
      return json(res, 201, registerClient(dataDir, body));
    }
    if (url.pathname === "/authorize" && req.method === "GET") {
      const clientId = url.searchParams.get("client_id");
      const redirectUri = url.searchParams.get("redirect_uri");
      const challenge = url.searchParams.get("code_challenge");
      const state = url.searchParams.get("state");
      const code = createAuthorizationCode(dataDir, {
        clientId,
        redirectUri,
        challenge,
        state,
        user: { login: "loopback", name: "Loopback", org: "test" },
      });
      const target = new URL(redirectUri);
      target.searchParams.set("code", code);
      target.searchParams.set("state", state);
      res.writeHead(302, { location: target.toString() });
      res.end();
      return;
    }
    if (url.pathname === "/token" && req.method === "POST") {
      const raw = await readBody(req);
      const contentType = req.headers["content-type"] || "";
      const body = contentType.includes("application/json")
        ? JSON.parse(raw || "{}")
        : Object.fromEntries(new URLSearchParams(raw).entries());
      const tokens = exchangeToken(dataDir, body);
      return json(res, 200, tokens);
    }
    if (url.pathname === "/revoke" && req.method === "POST") {
      const body = JSON.parse(await readBody(req));
      revokeToken(dataDir, body.token);
      return json(res, 200, {});
    }
    if (url.pathname === "/api/session" && req.method === "GET") {
      const auth = req.headers.authorization || "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      const user = userFromAccessToken(dataDir, token);
      if (!user) return json(res, 401, { error: "unauthorized" });
      return json(res, 200, { authenticated: true, ...user });
    }
    res.writeHead(404);
    res.end();
  } catch (error) {
    json(res, error.status || 500, { error: error.message || String(error) });
  }
});

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

server.listen(PORT, HOST, () => {
  process.stderr.write(`oauth-test-server ${originLabel()}\n`);
});

function originLabel() {
  return `http://${HOST}:${PORT}`;
}