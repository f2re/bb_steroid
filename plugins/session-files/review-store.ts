import { createHash } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { SessionIndex } from "./contract.ts";
import { analysisTag, explanationTag, type Explanation } from "./quick-contract.ts";

export const digest = (text: string) => createHash("sha256").update(text).digest("hex");
export const reviewKey = (threadId: string, path: string | null) =>
  "explain:" + threadId + ":" + (path === null ? "session" : digest(path));

export function changeRevisions(index: SessionIndex) {
  const files = new Map(index.files.map(({ path, revision, count, status, added, deleted }) =>
    [path, revision ?? JSON.stringify([count, status, added, deleted])]));
  const all = digest(JSON.stringify([...files].sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1)));
  return { all, files };
}

type StatusRow = { key: string; signature: string; id: string; phase: Explanation["phase"] };

export function createReviewStore(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    "CREATE TABLE batch_reviews (id TEXT PRIMARY KEY, job_key TEXT NOT NULL UNIQUE, thread_id TEXT NOT NULL, signature TEXT NOT NULL, result TEXT NOT NULL)",
    "CREATE INDEX reviews_by_thread ON batch_reviews(thread_id)",
  ]);
  const lookup = db.prepare<[string], { signature: string; result: string }>(
    "SELECT signature, result FROM batch_reviews WHERE job_key = ?");
  const entries = db.prepare<[string], StatusRow>(
    "SELECT job_key AS key, signature, id, json_extract(result, '$.phase') AS phase FROM batch_reviews WHERE thread_id = ?");
  const waiting = db.prepare<[], { threadId: string; result: string }>(
    "SELECT thread_id AS threadId, result FROM batch_reviews WHERE id NOT LIKE 'batch-%' AND json_extract(result, '$.phase') = 'waiting'");
  const store = db.prepare("INSERT OR REPLACE INTO batch_reviews (id,job_key,thread_id,signature,result) VALUES (?,?,?,?,?)");
  const update = db.prepare("UPDATE batch_reviews SET result = ? WHERE id = ?");
  const clear = db.prepare("DELETE FROM batch_reviews WHERE thread_id = ?");
  bb.events.on("thread.deleted", ({ thread }) => { clear.run(thread.id); });

  return {
    get(key: string) {
      const row = lookup.get(key);
      return row ? { signature: row.signature, result: JSON.parse(row.result) as Explanation } : null;
    },
    entries: (threadId: string) => entries.all(threadId),
    waiting: () => waiting.all().map(({ threadId, result }) => ({ threadId, result: JSON.parse(result) as Explanation })),
    start(threadId: string, key: string, signature: string, result: Explanation) {
      store.run(result.workerId, key, threadId, signature, JSON.stringify(result));
      bb.rpc.experimental_invalidate([analysisTag(threadId)]);
    },
    update(threadId: string, result: Explanation) {
      if (update.run(JSON.stringify(result), result.workerId).changes) {
        const tags = [explanationTag(result.workerId)];
        if (result.phase !== "waiting") tags.push(analysisTag(threadId));
        bb.rpc.experimental_invalidate(tags);
      }
    },
  };
}

export type ReviewStore = ReturnType<typeof createReviewStore>;
