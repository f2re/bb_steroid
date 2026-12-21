import assert from "node:assert/strict";
import { test } from "node:test";
import { providers } from "./contract.ts";
import { formatPercent, lowestRemaining, normalizeQuota, ringSummary } from "./quotas.ts";

test("the ring tracks the smallest remaining limit and clamps overage", () => {
  const provider = providers[0];
  const common = { label: "Weekly", kind: "weekly" as const, model: null, resetsAt: null };
  const quota = normalizeQuota(provider, "codex", {
    observedAt: 1000,
    usage: { status: "ok", windows: [
      { ...common, id: "weekly", usedPercent: 23 },
      { ...common, id: "overage", usedPercent: 114 },
    ] },
  });
  assert.deepEqual(quota.windows.map(({ remaining }) => remaining), [77, 0]);
  assert.equal(lowestRemaining(quota.windows), 0);
  assert.equal(formatPercent(0.4), "<1%");
});

test("a missing or unauthenticated account never becomes an empty quota", () => {
  const quota = normalizeQuota(providers[2], "claude-code", {
    observedAt: null, usage: { status: "unauthenticated" },
  });
  assert.equal(quota.status, "unauthenticated");
  assert.equal(lowestRemaining(quota.windows), null);
});

test("the Antigravity dial prefers the five-hour Gemini quota", () => {
  const common = { model: null, resetsAt: null };
  const windows = [
    { ...common, id: "1", kind: "five-hour", label: "Gemini 5h", remaining: 50 },
    { ...common, id: "2", kind: "weekly", label: "Gemini 7d", remaining: 48 },
    { ...common, id: "3", kind: "five-hour", label: "Claude/GPT 5h", remaining: 1 },
  ] as const;
  assert.deepEqual(ringSummary("antigravity", [...windows]), { remaining: 50, pool: "Gemini · 5 часов" });
  assert.deepEqual(ringSummary("antigravity", windows.slice(1)), { remaining: 48, pool: "Gemini" });
  assert.deepEqual(ringSummary("antigravity", windows.slice(2)), { remaining: 1, pool: null });
  assert.deepEqual(ringSummary("codex", [...windows]), { remaining: 1, pool: null });
});
