import test from "node:test";
import assert from "node:assert/strict";
import { resolveBotzAuthToken } from "../../src/oauth-client.mjs";

test("resolveBotzAuthToken prefers BOTZ_AUTH_TOKEN", () => {
  const prev = process.env.BOTZ_AUTH_TOKEN;
  process.env.BOTZ_AUTH_TOKEN = "test-token-unified";
  try {
    assert.equal(resolveBotzAuthToken(process.env), "test-token-unified");
  } finally {
    if (prev === undefined) delete process.env.BOTZ_AUTH_TOKEN;
    else process.env.BOTZ_AUTH_TOKEN = prev;
  }
});