import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { Change } from "./contract.ts";

const fileIndex = z.object({
  partial: z.boolean(),
  files: z.array(z.object({
    path: z.string().min(1).max(4096), status: z.string(), count: z.number().int().positive(),
  })),
});
const fileDetails = z.object({
  partial: z.boolean(),
  changes: z.array(z.object({ path: z.string(), status: z.string(), patch: z.string().nullable() })),
});
type IndexFile = z.infer<typeof fileIndex>["files"][number];
type ConversationEntry = { messageSeq: number; role: "user" | "assistant"; preview: string };
type ExpandedEntry = { messageSeq: number; role: ConversationEntry["role"]; text: string; excerpt: boolean };
export type ConversationEvidence = { total: number; omitted: number; messages: ExpandedEntry[] };

export function acrossHistory<T>(items: readonly T[], maximum: number): T[] {
  if (maximum <= 0) return [];
  if (maximum === 1) return items.slice(-1);
  if (items.length <= maximum) return [...items];
  return Array.from({ length: maximum }, (_, index) => items[Math.round(index * (items.length - 1) / (maximum - 1))]);
}

export function buildConversationEvidence(outline: ConversationEntry[], expanded: Map<number, string>): ConversationEvidence {
  const ordered = [...outline].sort((a, b) => a.messageSeq - b.messageSeq);
  const keep = new Set([
    ...acrossHistory(ordered, 100),
    ...acrossHistory(ordered.filter(({ role }) => role === "user"), 36),
  ]);
  const chosen = ordered.filter((row) => keep.has(row));
  const perMessage = Math.min(540, Math.floor(24_000 / Math.max(1, chosen.length)));
  const messages = chosen.map(({ messageSeq, role, preview }) => {
    const full = expanded.get(messageSeq);
    const text = (full ?? preview).slice(0, full === undefined ? perMessage : 1900);
    return { messageSeq, role, text, excerpt: full === undefined || text.length < full.length };
  });
  return { total: ordered.length, omitted: ordered.length - messages.length, messages };
}

export function readSession(bb: BbPluginApi) {
  async function index(threadId: string, signal: AbortSignal) {
    try {
      const result = await bb.sdk.plugins.callRpc({
        pluginId: "session-files", method: "session", input: { threadId }, outputSchema: fileIndex, signal,
      });
      return { ...result, source: "session-files" as const };
    } catch {
      signal.throwIfAborted();
      const result = await bb.sdk.plugins.callRpc({
        pluginId: "task-changes", method: "sessionIndex", input: { threadId }, outputSchema: fileIndex, signal,
      });
      return { ...result, source: "task-changes" as const };
    }
  }

  async function details(threadId: string, file: IndexFile, source: "session-files" | "task-changes", signal: AbortSignal): Promise<Change> {
    try {
      const { changes, partial } = await bb.sdk.plugins.callRpc({
        pluginId: source, method: source === "session-files" ? "file" : "sessionFile",
        input: { threadId, path: file.path }, outputSchema: fileDetails, signal,
      });
      const available = changes.filter(({ patch }) => Boolean(patch));
      const evidence = acrossHistory(available, 4);
      return {
        path: file.path,
        status: file.status,
        patch: null,
        recordedEdits: {
          count: Math.max(file.count, changes.length),
          incomplete: partial || evidence.length < Math.max(file.count, changes.length) || evidence.some(({ patch }) => patch!.length > 650),
          excerpts: evidence.map((edit) => ({ status: edit.status, patch: edit.patch!.slice(0, 650) })),
        },
      };
    } catch {
      signal.throwIfAborted();
      return { path: file.path, status: file.status, patch: null, recordedEdits: { count: file.count, incomplete: true, excerpts: [] } };
    }
  }

  async function conversation(threadId: string, signal: AbortSignal): Promise<ConversationEvidence> {
    let outline: ConversationEntry[];
    try {
      const result = await bb.sdk.threads.conversationOutline({ threadId, signal });
      outline = result.items;
    } catch {
      signal.throwIfAborted();
      const result = await bb.sdk.threads.timeline({ threadId, segmentLimit: "12", signal });
      const rows = result.rows.flatMap((row) => row.kind === "turn" && row.children ? row.children : [row]);
      outline = rows.flatMap((row) => row.kind === "conversation"
        ? [{ messageSeq: row.messageSeq, role: row.role, preview: row.text }] : []);
    }
    const userMessages = acrossHistory(outline.filter(({ role }) => role === "user").sort((a, b) => a.messageSeq - b.messageSeq), 16);
    const expanded = new Map<number, string>();
    for (let i = 0; i < userMessages.length; i += 6) {
      await Promise.all(userMessages.slice(i, i + 6).map(async ({ messageSeq }) => {
        const result = await bb.sdk.threads.message({ threadId, seq: messageSeq, signal }).catch(() => null);
        if (result?.message.role === "user") expanded.set(messageSeq, result.message.text);
      }));
      signal.throwIfAborted();
    }
    return buildConversationEvidence(outline, expanded);
  }

  return { index, details, conversation };
}
