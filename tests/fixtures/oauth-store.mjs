import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function b64url(buffer) {
  return Buffer.from(buffer).toString("base64url");
}

export function pkceChallengeS256(verifier) {
  return b64url(createHash("sha256").update(verifier).digest());
}

export function allowedCliRedirect(uri) {
  try {
    const url = new URL(uri);
    return (
      url.protocol === "http:" &&
      (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
      Boolean(url.port) &&
      url.pathname === "/callback" &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

function storePath(dataDir) {
  return join(dataDir, "oauth-store.json");
}

function loadStore(dataDir) {
  const path = storePath(dataDir);
  if (!existsSync(path)) return { clients: {}, codes: {}, access: {}, refresh: {} };
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return { clients: {}, codes: {}, access: {}, refresh: {} };
  }
}

function saveStore(dataDir, store) {
  mkdirSync(dirname(storePath(dataDir)), { recursive: true });
  writeFileSync(storePath(dataDir), `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
}

function prune(store) {
  const now = Date.now();
  for (const [key, row] of Object.entries(store.codes || {})) {
    if (!row?.exp || row.exp < now) delete store.codes[key];
  }
  for (const [key, row] of Object.entries(store.access || {})) {
    if (!row?.exp || row.exp < now) delete store.access[key];
  }
  for (const [key, row] of Object.entries(store.refresh || {})) {
    if (!row?.exp || row.exp < now) delete store.refresh[key];
  }
}

export function oauthMetadata(origin) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/authorize`,
    token_endpoint: `${origin}/token`,
    registration_endpoint: `${origin}/register`,
    revocation_endpoint: `${origin}/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
  };
}

export function registerClient(dataDir, body = {}) {
  const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  if (!redirectUris.length || redirectUris.some((uri) => !allowedCliRedirect(uri))) {
    const error = new Error("invalid_redirect_uri");
    error.status = 400;
    throw error;
  }
  const clientId = `cli_${randomBytes(12).toString("hex")}`;
  const store = loadStore(dataDir);
  store.clients[clientId] = {
    client_id: clientId,
    redirect_uris: redirectUris,
    token_endpoint_auth_method: "none",
    created_at: Date.now(),
  };
  saveStore(dataDir, store);
  return {
    client_id: clientId,
    redirect_uris: redirectUris,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  };
}

export function createAuthorizationCode(dataDir, { clientId, redirectUri, challenge, state, user }) {
  if (!allowedCliRedirect(redirectUri)) {
    const error = new Error("invalid_redirect_uri");
    error.status = 400;
    throw error;
  }
  const store = loadStore(dataDir);
  const client = store.clients[clientId];
  if (!client || !client.redirect_uris.includes(redirectUri)) {
    const error = new Error("invalid_client");
    error.status = 400;
    throw error;
  }
  if (!challenge) {
    const error = new Error("invalid_request");
    error.status = 400;
    throw error;
  }
  const code = randomBytes(24).toString("base64url");
  store.codes[sha256(code)] = {
    clientId,
    redirectUri,
    challenge,
    state: state || "",
    user,
    exp: Date.now() + CODE_TTL_MS,
  };
  saveStore(dataDir, store);
  return code;
}

function issueTokens(store, user, clientId) {
  const access = randomBytes(32).toString("base64url");
  const refresh = randomBytes(32).toString("base64url");
  store.access[sha256(access)] = { user, clientId, exp: Date.now() + ACCESS_TTL_MS };
  store.refresh[sha256(refresh)] = { user, clientId, exp: Date.now() + REFRESH_TTL_MS };
  return {
    access_token: access,
    refresh_token: refresh,
    token_type: "Bearer",
    expires_in: Math.floor(ACCESS_TTL_MS / 1000),
    scope: "analysis",
  };
}

export function exchangeToken(dataDir, body = {}) {
  const store = loadStore(dataDir);
  prune(store);
  if (body.grant_type === "authorization_code") {
    const row = store.codes[sha256(String(body.code || ""))];
    delete store.codes[sha256(String(body.code || ""))];
    if (!row || row.exp < Date.now()) {
      saveStore(dataDir, store);
      const error = new Error("invalid_grant");
      error.status = 400;
      throw error;
    }
    if (row.clientId !== body.client_id || row.redirectUri !== body.redirect_uri) {
      saveStore(dataDir, store);
      const error = new Error("invalid_grant");
      error.status = 400;
      throw error;
    }
    if (pkceChallengeS256(String(body.code_verifier || "")) !== row.challenge) {
      saveStore(dataDir, store);
      const error = new Error("invalid_grant");
      error.status = 400;
      throw error;
    }
    const tokens = issueTokens(store, row.user, row.clientId);
    saveStore(dataDir, store);
    return tokens;
  }
  if (body.grant_type === "refresh_token") {
    const key = sha256(String(body.refresh_token || ""));
    const row = store.refresh[key];
    delete store.refresh[key];
    if (!row || row.exp < Date.now() || (body.client_id && row.clientId !== body.client_id)) {
      saveStore(dataDir, store);
      const error = new Error("invalid_grant");
      error.status = 400;
      throw error;
    }
    const tokens = issueTokens(store, row.user, row.clientId);
    saveStore(dataDir, store);
    return tokens;
  }
  const error = new Error("unsupported_grant_type");
  error.status = 400;
  throw error;
}

export function revokeToken(dataDir, token) {
  const store = loadStore(dataDir);
  const key = sha256(String(token || ""));
  delete store.access[key];
  delete store.refresh[key];
  saveStore(dataDir, store);
}

export function userFromAccessToken(dataDir, token) {
  if (!token) return null;
  const store = loadStore(dataDir);
  const row = store.access[sha256(token)];
  if (!row || row.exp < Date.now()) return null;
  return row.user;
}
