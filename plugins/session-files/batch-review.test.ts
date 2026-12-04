import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createBatchReview, parseBatchResult, partitionFiles } from "./batch-review.ts";
import { createReviewStore } from "./review-store.ts";

test("splits all 65 files while rejecting batch answers that silently omit files", () => {
  const paths = Array.from({ length: 65 }, (_, index) => `section/file-${index}.ts`);
  assert.deepEqual(partitionFiles(paths).map((files) => files.length), [24, 24, 17]);
  assert.deepEqual(partitionFiles(paths).flat(), paths);
  assert.throws(() => parseBatchResult(JSON.stringify({ summary: "Итог", files: [1, 3].map((file) => ({ file, status: "inside", boundary: null, reason: null })) }), 3));
});

test("summarizes all batches and preserves findings omitted by the synthesis model", async () => {
  const db = new DatabaseSync(":memory:");
  const replies = new Map<string, string>();
  const visited: string[] = [];
  let seenBatches = 0;
  const bb = {
    storage: { database: () => db, migrate: (db: DatabaseSync, statements: string[]) => {
      for (const statement of statements) db.exec(statement);
    } },
    sdk: { threads: {
      spawn: async ({ input }: { input: { text: string }[] }) => {
        const id = String(replies.size + 1);
        const prompt = input[0].text;
        if (prompt.startsWith("This is one batch")) {
          const files = JSON.parse(prompt.split("Stable file numbers for this batch: ")[1].split("\n")[0]) as { path: string; file: number }[];
          visited.push(...files.map(({ path }) => path));
          seenBatches++;
          replies.set(id, JSON.stringify({
            summary: `Порция ${seenBatches}`,
            files: files.map(({ file }) => file === 1
              ? { file, status: "confirmed", boundary: "Граница", reason: "Основание" }
              : { file, status: "inside", boundary: null, reason: null }),
          }));
        } else replies.set(id, "Сводка без списка выходов.");
        return { id };
      },
      wait: async ({ status }: { status: string }) => status === "idle"
        ? { target: { kind: "status", status } } : new Promise(() => {}),
      output: async ({ threadId }: { threadId: string }) => ({ output: replies.get(threadId) }),
      stop: async () => {}, archive: async () => {},
    } },
    events: { on() {} }, rpc: { experimental_invalidate() {} }, log: { warn() {} },
  } as unknown as BbPluginApi;
  const reviews = createReviewStore(bb);
  const batch = createBatchReview(bb, reviews, new AbortController().signal);
  const files = Array.from({ length: 41 }, (_, index) => ({
    path: `zone/${index}.ts`, added: 1, deleted: 0, count: 1, status: "modified" as const,
  }));
  const result = batch.start({
    key: "session", signature: "v1", threadId: "owner", files,
    settings: { model: "example", providerId: "codex", reasoningLevel: null, serviceTier: null, context: "" },
    base: { projectId: "project", environment: { type: "project-default" } },
    async prompt() { return "Test batch"; },
  });
  assert.equal(result.phase, "waiting");
  for (let i = 0; i < 100 && reviews.get("session")?.result.phase === "waiting"; i++) await delay(5);
  const final = reviews.get("session")?.result;
  assert.equal(final?.phase, "ready");
  assert.match(final!.markdown!, /Сводка без списка выходов/);
  assert.match(final!.markdown!, /zone\/0.ts/);
  assert.match(final!.markdown!, /zone\/24.ts/);
  assert.deepEqual(visited, files.map(({ path }) => path));
  assert.deepEqual(final?.progress, { completed: 2, total: 2 });
  db.close();
});
