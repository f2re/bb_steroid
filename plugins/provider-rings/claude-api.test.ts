import assert from "node:assert/strict";
import { test } from "node:test";
import { checkClaudeApi, profileFromSettings } from "./claude-api.ts";

test("keeps the API route with its matching credential, and never follows redirects", async () => {
  const profile = profileFromSettings({ env: {
    ANTHROPIC_BASE_URL: "https://api.example.org/anthropic/v1", ANTHROPIC_AUTH_TOKEN: "fake-fixture",
  } });
  const result = await checkClaudeApi(profile, new AbortController().signal, async (url, init) => {
    assert.equal(String(url), "https://api.example.org/anthropic/v1/models?limit=1");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fake-fixture");
    assert.equal(init?.redirect, "manual");
    return Response.json({ data: [{ id: "test-model" }] });
  });
  assert.equal(result, "ready");
});

test("distinguishes an API authentication failure from a missing subscription", async () => {
  const profile = profileFromSettings({ env: { ANTHROPIC_API_KEY: "fake-fixture" } });
  const signal = new AbortController().signal;
  assert.equal(await checkClaudeApi(profile, signal, async () => new Response(null, { status: 403 })), "rejected");
  assert.equal(await checkClaudeApi(profile, signal, async () => new Response(null, { status: 404 })), "unverified");
  assert.equal(await checkClaudeApi(null, signal), "none");
});
