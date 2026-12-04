import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { SessionIndex } from "./contract.ts";
import { registerQuickExplanations } from "./quick.ts";
import type { Explanation, ReviewSettings } from "./quick-contract.ts";

test("single and batched reviews reuse active or saved work until the relevant edits change", async () => {
  const db = new DatabaseSync(":memory:");
  const dispose: (() => void)[] = [];
  const index: SessionIndex = {
    partial: false,
    files: Array.from({ length: 41 }, (_, i) => ({
      path: `src/${i}.ts`, count: 1, added: 1, deleted: 1, status: "modified", revision: `report:${i}`,
    })),
  };
  type Target = { threadId: string; path: string | null };
  type Request = Target & ReviewSettings & { useNewSettings?: boolean };
  let handlers!: {
    requestExplanation(input: Request): Promise<Explanation>;
    explanation(input: Target & { workerId: string }): Explanation;
  };
  let timelines = 0;
  let workers = 0;
  let allowAnswers!: () => void;
  const answersReady = new Promise<void>((resolve) => { allowAnswers = resolve; });
  const outputs = new Map<string, string>();
  const bb = {
    storage: { database: () => db, migrate: (db: DatabaseSync, migrations: string[]) => {
      for (const sql of migrations) db.exec(sql);
    } },
    onDispose(fn: () => void) { dispose.push(fn); },
    events: { on() {} },
    rpc: {
      register(_contract: unknown, registered: typeof handlers) { handlers = registered; },
      experimental_invalidate() {},
    },
    sdk: {
      threads: {
        get: async () => ({ id: "source", projectId: "project", environmentId: "env", visibility: "visible", archivedAt: null }),
        timeline: async () => {
          timelines++;
          return { rows: [{ kind: "conversation", role: "user", text: `Message ${timelines}` }] };
        },
        events: { list: async () => [] },
        spawn: async ({ input }: { input: { text: string }[] }) => {
          const id = `worker-${++workers}`;
          const numbers = input[0].text.split("Stable file numbers for this batch: ")[1]?.split("\n")[0];
          outputs.set(id, numbers ? JSON.stringify({
            summary: "Краткий итог",
            files: (JSON.parse(numbers) as { file: number }[]).map(({ file }) =>
              ({ file, status: "inside", boundary: null, reason: null })),
          }) : "Краткое объяснение.");
          return { id };
        },
        wait: async ({ status }: { status: string }) => status === "idle"
          ? answersReady.then(() => ({ target: { kind: "status", status } })) : new Promise(() => {}),
        output: async ({ threadId }: { threadId: string }) => ({ output: outputs.get(threadId) }),
        stop: async () => {}, archive: async () => {},
      },
      environments: { get: async () => ({ path: null, hostId: "host" }) },
      projects: { list: async () => [{ id: "project", kind: "personal" }] },
      plugins: { callRpc: async () => ({ rules: "" }) },
    },
    log: { warn() {} },
  } as unknown as BbPluginApi;

  const { statuses } = registerQuickExplanations(bb, {
    getIndex: async () => index,
    getFile: async (_threadId, path) => ({
      changes: [{ path, status: "modified", patch: "@@ -1 +1 @@\n-before\n+after" }], partial: false,
    }),
  });
  const request: Request = {
    threadId: "source", path: null, providerId: "codex", model: "test", reasoningLevel: null, serviceTier: null, context: "",
  };
  const fileRequest = { ...request, path: index.files[0].path };
  const otherFile = { ...request, path: index.files[1].path };
  const phase = (path: string | null) => statuses("source", index).find((status) => status.path === path)?.phase;
  async function ready(path: string | null) {
    for (let i = 0; i < 100 && phase(path) === "waiting"; i++) await delay(5);
    assert.equal(phase(path), "ready");
  }

  try {
    const [batch, duplicate, file, other] = await Promise.all([
      handlers.requestExplanation(request), handlers.requestExplanation(request),
      handlers.requestExplanation(fileRequest), handlers.requestExplanation(otherFile),
    ]);
    assert.equal(batch.workerId, duplicate.workerId);
    assert.equal(phase(null), "waiting");
    assert.equal((await handlers.requestExplanation({ ...request, useNewSettings: true, model: "other" })).workerId, batch.workerId);
    allowAnswers();
    await Promise.all([ready(null), ready(fileRequest.path), ready(otherFile.path)]);
    assert.equal(workers, 5, "two batches, one synthesis, and two files");
    assert.equal(timelines, 3);
    assert.equal((await handlers.requestExplanation(request)).workerId, batch.workerId);
    assert.equal((await handlers.requestExplanation({ ...fileRequest, context: "Новое сообщение" })).workerId, file.workerId);
    assert.equal(handlers.explanation({ ...request, workerId: batch.workerId }).phase, "ready");
    assert.equal(timelines, 3, "cached reads skip collecting chat context");
    index.files[0].revision = "report:changed-with-identical-line-counts";
    assert.equal(phase(null), "stale");
    assert.equal(phase(fileRequest.path), "stale");
    assert.equal(phase(otherFile.path), "ready");
    assert.equal((await handlers.requestExplanation(otherFile)).workerId, other.workerId);
    assert.notEqual((await handlers.requestExplanation(fileRequest)).workerId, file.workerId);
    await ready(fileRequest.path);
  } finally {
    for (const fn of dispose) fn();
    db.close();
  }
});
