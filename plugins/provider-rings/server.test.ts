import assert from "node:assert/strict";
import { test } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { QUOTA_REFRESH_MS } from "./contract.ts";
import plugin from "./server.ts";

test("quota reads share a background refresh and retain values on failure", async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);
  let reads = 0;
  let blocked: Promise<void> | undefined;
  let fail = false;
  let remaining = 60;
  type Read = (input: { threadId: null }, context: object) => Promise<{
    providers: { id: string; status: string; windows: { remaining: number }[] }[];
    refreshing: boolean;
    refreshAfterMs: number;
  }>;
  let read!: Read;
  plugin({
    onDispose() {},
    hosts: { experimental_client: () => ({ call: async () => "none" }) },
    providers: { experimental_contributeEnv() {}, experimental_contributeEnvHealth() {} },
    sdk: {
      system: { config: async () => ({ primaryHostId: "host" }) },
      hosts: { get: async () => ({ name: "Host" }) },
      plugins: {
        async callRpc({ pluginId, method }: { pluginId: string; method: string }) {
          if (method.endsWith("listResources")) return { resources: pluginId === "provider-codex"
            ? [{ id: "resource", providerId: "codex", scope: { kind: "host", hostId: "host" } }]
            : [] };
          reads++;
          await blocked;
          if (fail) throw new Error("temporary error");
          return {
            observedAt: now,
            usage: { status: "ok", windows: [
              { id: "week", kind: "weekly", label: "Week", resetsAt: null, model: null, usedPercent: 100 - remaining },
            ] },
          };
        },
      },
    },
    rpc: { register: (_contract: unknown, handlers: { quotas: Read }) => { read = handlers.quotas; } },
  } as unknown as BbPluginApi);

  const quotas = () => read({ threadId: null }, {});
  const codex = (value: Awaited<ReturnType<Read>>) => value.providers.find(({ id }) => id === "codex")!;
  assert.equal(codex(await quotas()).windows[0].remaining, 60);
  assert.equal((await quotas()).refreshAfterMs, QUOTA_REFRESH_MS);
  assert.equal(reads, 1);

  now += QUOTA_REFRESH_MS;
  let release!: () => void;
  blocked = new Promise((resolve) => { release = resolve; });
  remaining = 40;
  const refreshing = await quotas();
  assert.equal(refreshing.refreshing, true);
  assert.equal(codex(refreshing).windows[0].remaining, 60);
  assert.equal((await quotas()).refreshing, true);
  assert.equal(reads, 2);
  release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(codex(await quotas()).windows[0].remaining, 40);

  now += QUOTA_REFRESH_MS;
  fail = true;
  await quotas();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const afterError = await quotas();
  assert.equal(afterError.refreshing, false);
  assert.equal(codex(afterError).status, "error");
  assert.equal(codex(afterError).windows[0].remaining, 40);
  assert.equal(reads, 3);
});
