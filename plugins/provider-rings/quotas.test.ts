import assert from "node:assert/strict";
import { test } from "node:test";
import { providers } from "./contract.ts";
import { formatPercent, lowestRemaining, normalizeQuota } from "./quotas.ts";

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
