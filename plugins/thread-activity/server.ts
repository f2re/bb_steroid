import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { api } from "./contract.ts";
import { retention, summarizeMessages, type Messages } from "./activity.ts";

export default function plugin(bb: BbPluginApi) {
  const life = new AbortController();
  bb.onDispose(() => life.abort());
  const cache = new Map<string, { until: number; result: Promise<Messages> }>();
  const invalidate = (threadId: string) => {
    cache.delete(threadId);
    bb.rpc.experimental_invalidate([threadId]);
  };
  bb.events.on("thread.active", ({ thread }) => invalidate(thread.id));
  bb.events.on("experimental_thread.settled", ({ thread }) => invalidate(thread.id));
  bb.events.on("message.dispatched", ({ entry }) => invalidate(entry.threadId));

  function read(threadId: string) {
    const now = Date.now();
    const saved = cache.get(threadId);
    if (saved && saved.until > now) return saved.result;
    const signal = life.signal;
    const result = Promise.all([
      bb.sdk.threads.timeline({ threadId, segmentLimit: "32", includeNestedRows: "false", deferContent: "true", signal }),
      bb.sdk.threads.events.list({ threadId, types: ["turn/completed"], order: "desc", limit: "64", signal }),
    ]).then(([timeline, events]) => {
      const completed = new Set(events.flatMap(event =>
        event.type === "turn/completed" && event.scope.kind === "turn" && event.data.status === "completed" ? [event.scope.turnId] : []));
      const messages = summarizeMessages(timeline.rows.filter(row => now - row.createdAt < retention), completed);
      const earlier = messages.timestamps.at(-1);
      return timeline.timelinePage.olderCursor && earlier !== undefined ? { ...messages, olderThan: earlier } : messages;
    }).catch((error: unknown) => {
      if (cache.get(threadId)?.result === result) cache.delete(threadId);
      throw error;
    });
    cache.set(threadId, { until: now + 120_000, result });
    if (cache.size > 400) cache.delete(cache.keys().next().value!);
    return result;
  }

  bb.rpc.register(api, {
    async activity({ ids }) {
      const output: Record<string, Messages> = {};
      for (let start = 0; start < ids.length; start += 5) {
        await Promise.allSettled(ids.slice(start, start + 5).map(async id => { output[id] = await read(id); }));
      }
      return output;
    },
  });
}
