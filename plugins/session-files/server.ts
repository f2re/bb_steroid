import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { api, fileHistory, index, type Change, type Review } from "./contract.ts";
import { recordedFilePath } from "./paths.ts";
import { registerQuickExplanations } from "./quick.ts";
import { countPatchLines, sumLineCounts, type LineCounts } from "./line-counts.ts";

const STORAGE_PREFIX = "chat:";
type HistoricalFile = { changes: Change[]; total: number; counts: LineCounts | null; latestSeq: string };
const outsideWorkspace = (path: string) => /^(?:\/|[a-z]:\/)/i.test(path);

export default function plugin(bb: BbPluginApi) {
  async function capturedIndex(threadId: string, signal: AbortSignal) {
    return bb.sdk.plugins.callRpc({
      pluginId: "task-changes", method: "sessionIndex",
      input: { threadId }, outputSchema: index, signal,
    });
  }

  const historicalCache = new Map<string, { updatedAt: number; data: Map<string, HistoricalFile> }>();
  async function fromHistory(threadId: string, signal: AbortSignal) {
    const thread = await bb.sdk.threads.get({ threadId, signal });
    const cached = historicalCache.get(threadId);
    if (cached?.updatedAt === thread.updatedAt) return cached.data;
    const environment = thread.environmentId && await bb.sdk.environments.get({ environmentId: thread.environmentId, signal });
    const root = environment ? environment.path : null;
    const files = new Map<string, HistoricalFile>();
    let beforeSeq: string | undefined;
    while (!signal.aborted) {
      const rows = await bb.sdk.threads.events.list({
        threadId, beforeSeq, limit: "200", order: "desc", types: ["item/completed"], signal,
      });
      if (!rows.length) break;
      for (const row of rows) {
        if (row.type !== "item/completed" || row.data.item.type !== "fileChange" ||
            row.data.item.status !== "completed") continue;
        for (const edit of row.data.item.changes) {
          // Retain an external path only when the provider recorded the edit itself.
          // No file is opened by this fallback.
          const path = recordedFilePath(edit.movePath ?? edit.path, root);
          if (!path) continue;
          const record = files.get(path) ?? { changes: [], total: 0, counts: { added: 0, deleted: 0 }, latestSeq: String(row.seq) };
          if (!files.has(path) && files.size >= 2000) continue;
          record.total++;
          const change: Change = {
            path, status: edit.kind === "add" ? "added" : edit.kind === "delete" ? "deleted" : "modified",
            patch: edit.diff && edit.diff.length <= 16_000 ? edit.diff : null,
          };
          if (record.changes.length < 20) record.changes.unshift(change);
          else record.changes[0] = change;
          record.counts = sumLineCounts(record.counts, countPatchLines(edit.diff));
          files.set(path, record);
        }
      }
      const next = String(rows.at(-1)!.seq);
      if (next === beforeSeq) break;
      beforeSeq = next;
    }
    signal.throwIfAborted();
    if (historicalCache.size >= 12) historicalCache.delete(historicalCache.keys().next().value!);
    historicalCache.set(threadId, { updatedAt: thread.updatedAt, data: files });
    return files;
  }

  async function getIndex(threadId: string, signal: AbortSignal) {
    const captured = await capturedIndex(threadId, signal).catch(() => null);
    const history = await fromHistory(threadId, signal).catch((error) => {
      if (!captured) throw error;
      return new Map<string, HistoricalFile>();
    });
    const files = new Map(captured?.files.map((entry) => [entry.path, entry]));
    let partial = !captured || captured.partial;
    for (const [path, { changes, total, counts, latestSeq }] of history) {
      if (files.has(path) && !outsideWorkspace(path)) continue;
      files.set(path, {
        path, status: changes.at(-1)!.status, count: total,
        added: counts?.added ?? null, deleted: counts?.deleted ?? null,
        revision: "history:" + latestSeq,
      });
      partial = true;
    }
    return { partial, files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)) };
  }

  async function getFile(threadId: string, path: string, signal: AbortSignal) {
    const captured = await bb.sdk.plugins.callRpc({
      pluginId: "task-changes", method: "sessionFile", input: { threadId, path }, outputSchema: fileHistory, signal,
    }).catch(() => null);
    if (captured?.changes.length && !outsideWorkspace(path)) return captured;
    const changes = (await fromHistory(threadId, signal)).get(path)?.changes ?? [];
    return changes.length ? { changes, partial: true } : captured ?? { changes: [], partial: true };
  }

  const explanations = registerQuickExplanations(bb, { getFile, getIndex });

  bb.rpc.register(api, {
    indexChanged({ threadId }, { experimental_caller }) {
      const ok = experimental_caller.kind === "plugin" && experimental_caller.pluginId === "task-changes";
      if (ok) bb.rpc.experimental_invalidate([threadId]);
      return { ok };
    },
    async session({ threadId }, { experimental_signal: signal }) {
      const [data, review, thread] = await Promise.all([
        getIndex(threadId, signal), bb.storage.kv.get<Review>(STORAGE_PREFIX + threadId),
        bb.sdk.threads.get({ threadId, signal }),
      ]);
      return { ...data, review: review ?? null, active: ["active", "starting"].includes(thread.status),
        explanations: explanations.statuses(threadId, data) };
    },
    file: ({ threadId, path }, { experimental_signal: signal }) => getFile(threadId, path, signal),
  });

  bb.events.on("thread.idle", ({ thread }) => {
    if (thread.visibility === "visible") bb.rpc.experimental_invalidate([thread.id]);
  });
  bb.events.on("thread.deleted", async ({ thread }) => {
    historicalCache.delete(thread.id);
    if (thread.visibility === "visible") await bb.storage.kv.delete(STORAGE_PREFIX + thread.id);
  });
}
