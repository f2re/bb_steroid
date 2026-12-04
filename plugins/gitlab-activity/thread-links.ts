import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { linkedChatsTag, targetKey, threadLinksTag, type Detail, type SavedItem, type Target } from "./contract.ts";

export function createThreadLinks(
  bb: BbPluginApi,
  gitlabHost: () => Promise<string>,
  getDetail: (item: Target) => Promise<Detail>,
) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    "CREATE TABLE thread_links (host TEXT NOT NULL, thread_id TEXT NOT NULL, item_key TEXT NOT NULL, data TEXT NOT NULL, linked_at INTEGER NOT NULL, PRIMARY KEY (host, thread_id, item_key))",
    "CREATE INDEX thread_links_by_item ON thread_links (host, item_key, linked_at DESC)",
    "CREATE INDEX thread_links_by_thread ON thread_links (thread_id)",
  ]);
  const byThread = db.prepare<[string, string], { data: string }>(
    "SELECT data FROM thread_links WHERE host = ? AND thread_id = ? ORDER BY linked_at DESC, item_key LIMIT 50");
  const byItem = db.prepare<[string, string], { id: string }>(
    "SELECT thread_id AS id FROM thread_links WHERE host = ? AND item_key = ? ORDER BY linked_at DESC, thread_id LIMIT 50");
  const byThreadId = db.prepare<[string], { item_key: string }>("SELECT DISTINCT item_key FROM thread_links WHERE thread_id = ?");
  const save = db.prepare("INSERT OR IGNORE INTO thread_links(host,thread_id,item_key,data,linked_at) VALUES(?,?,?,?,?)");
  const remove = db.prepare("DELETE FROM thread_links WHERE host = ? AND thread_id = ? AND item_key = ?");
  const removeThread = db.prepare("DELETE FROM thread_links WHERE thread_id = ?");
  const itemsOf = (host: string, threadId: string) => byThread.all(host, threadId).map(({ data }) => JSON.parse(data) as SavedItem);
  const invalidate = (threadId: string) => {
    const tags = byThreadId.all(threadId).map(({ item_key }) => "item-links:" + item_key);
    if (tags.length) bb.rpc.experimental_invalidate(tags);
  };
  for (const event of ["thread.active", "thread.idle", "thread.failed", "thread.archived", "thread.unarchived"] as const) {
    bb.events.on(event, ({ thread }) => invalidate(thread.id));
  }
  bb.events.on("thread.deleted", ({ thread }) => {
    const tags = byThreadId.all(thread.id).map(({ item_key }) => "item-links:" + item_key);
    if (removeThread.run(thread.id).changes) bb.rpc.experimental_invalidate([threadLinksTag(thread.id), ...tags]);
  });

  return {
    async threadLinks(threadId: string) {
      return itemsOf(await gitlabHost(), threadId);
    },
    async linkedChats(item: Target, signal: AbortSignal) {
      const ids = byItem.all(await gitlabHost(), targetKey(item)).map(({ id }) => id);
      if (!ids.length) return [];
      const active = await bb.sdk.threads.list({ threadIds: ids, archived: false, limit: ids.length, signal });
      const seen = new Set(active.map(({ id }) => id));
      const missing = ids.filter((id) => !seen.has(id));
      const archived = missing.length
        ? await bb.sdk.threads.list({ threadIds: missing, archived: true, limit: missing.length, signal }) : [];
      const visible = [...active, ...archived].filter(({ visibility }) => visibility === "visible")
        .sort((a, b) => Number(a.archivedAt !== null) - Number(b.archivedAt !== null) || b.updatedAt - a.updatedAt);
      const working = visible.filter(({ status }) => status === "active" || status === "starting").slice(0, 4);
      const requests = new Map(await Promise.all(working.map(async ({ id }) => {
        const rows = await bb.sdk.threads.events.list({
          threadId: id, types: ["client/turn/requested"], order: "desc", limit: "1", signal,
        }).catch(() => []);
        const event = rows[0];
        const text = event?.type === "client/turn/requested" && event.data.initiator === "user" ? event.data.input
          .flatMap((part) => part.type === "text" && part.visibility !== "agent-only" ? [part.text] : [])
          .join(" ").replace(/\s+/g, " ").trim() : "";
        return [id, text.length > 180 ? text.slice(0, 177).trimEnd() + "…" : text || null] as const;
      })));
      signal.throwIfAborted();
      return visible.map(({ id, title, status, updatedAt, archivedAt }) =>
        ({ id, title: title ?? "Без названия", status, updatedAt, archived: archivedAt !== null, currentRequest: requests.get(id) ?? null }));
    },
    async set(threadId: string, item: Target, linked: boolean, signal: AbortSignal) {
      const host = await gitlabHost();
      if (!host) throw new Error("Укажите хост GitLab.");
      const key = targetKey(item);
      if (linked) {
        if (itemsOf(host, threadId).some((entry) => targetKey(entry) === key)) return itemsOf(host, threadId);
        const [thread, { entry }] = await Promise.all([bb.sdk.threads.get({ threadId, signal }), getDetail(item)]);
        if (thread.visibility !== "visible" || targetKey(entry) !== key || await gitlabHost() !== host) {
          throw new Error("Чат или карточка GitLab недоступны.");
        }
        signal.throwIfAborted();
        const { projectId, iid, kind, project, title, url, state } = entry;
        save.run(host, threadId, key, JSON.stringify({ projectId, iid, kind, project, title, url, state }), Date.now());
      } else {
        remove.run(host, threadId, key);
      }
      bb.rpc.experimental_invalidate([threadLinksTag(threadId), linkedChatsTag(item)]);
      return itemsOf(host, threadId);
    },
  };
}
