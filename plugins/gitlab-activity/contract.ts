import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const hostname = z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?::[0-9]{1,5})?$/i);
const id = z.number().int().positive();
export const target = z.object({ projectId: id, iid: id, kind: z.enum(["issue", "task", "mr"]) });
export const entry = target.extend({
  project: z.string(), title: z.string(), url: z.string(), updatedAt: z.string(), state: z.string(),
  branch: z.string().nullable(), sourceProjectId: id.nullable(), targetBranch: z.string().nullable(),
  reasons: z.array(z.string()), pending: z.boolean(), note: z.string().nullable(),
  completed: z.number().int().nonnegative(), tasks: z.number().int().nonnegative(),
});
const chat = z.object({ id: z.string(), title: z.string(), status: z.string(), updatedAt: z.number() });
const thread = z.object({ threadId: z.string().min(1).max(160) });
const savedItem = entry.pick({ projectId: true, iid: true, kind: true, project: true, title: true, url: true, state: true });
const checkout = z.object({
  id: z.string(), projectId: z.string(), project: z.string(), repo: z.string().nullable(), branch: z.string().nullable(),
  label: z.string(), status: z.string(), updatedAt: z.number(), worktree: z.boolean(), chats: z.array(chat),
  origin: z.enum(["bb", "git-tree", "git-branch"]).default("bb"),
  lastCommitAt: z.number().nullable().default(null),
});
const branch = z.object({ projectId: id, project: z.string(), name: z.string(), url: z.string(), updatedAt: z.string(), stale: z.boolean() });
const remote = z.object({ user: z.string(), entries: z.array(entry), branches: z.array(branch), warnings: z.array(z.string()) });
const note = z.object({ id, author: z.string(), body: z.string(), at: z.string(), system: z.boolean(), unresolved: z.boolean() });
const detail = z.object({
  entry, description: z.string(), notes: z.array(note), related: z.array(entry), children: z.array(entry),
  pipeline: z.string().nullable(), warnings: z.array(z.string()),
});
const model = z.object({
  providerId: z.string().min(1).max(140), model: z.string().min(1).max(140),
  reasoningLevel: z.string().max(80).nullable(), serviceTier: z.string().max(80).nullable(),
});
const analysis = z.object({ signature: z.string(), phase: z.enum(["waiting", "ready", "failed"]), answer: z.string().nullable() });
const comment = target.extend({ body: z.string().trim().min(1).max(12_000) });

export const api = defineRpcContract({
  feed: {
    input: z.object({}), tags: () => ["feed"],
    output: z.object({
      host: z.string(), state: z.enum(["setup", "ready", "error", "stale"]), user: z.string().nullable(),
      syncedAt: z.number().nullable(), entries: z.array(entry), branches: z.array(branch),
      checkouts: z.array(checkout), warnings: z.array(z.string()),
    }),
  },
  refresh: { input: z.object({}), output: z.object({ ok: z.boolean() }) },
  detail: { input: target, output: detail, tags: (input) => [targetKey(input)] },
  comment: { input: comment, output: note },
  threadLinks: { input: thread, output: z.array(savedItem), tags: ({ threadId }) => [threadLinksTag(threadId)] },
  linkedChats: {
    input: target, output: z.array(chat.extend({ archived: z.boolean(), currentRequest: z.string().nullable() })),
    tags: (input) => [linkedChatsTag(input)],
  },
  setThreadLink: {
    input: thread.extend({ item: target, linked: z.boolean() }),
    output: z.array(savedItem),
  },
  analyze: { input: z.object({ target: target.nullable(), model }), output: analysis },
  analysis: {
    input: z.object({ signature: z.string().regex(/^[a-f0-9]{64}$/) }),
    output: analysis.nullable(), tags: ({ signature }) => [signature],
  },
});

export const hostApi = defineRpcContract({
  sync: { input: z.object({ host: hostname, projects: z.array(z.string()).max(6) }), output: remote },
  inspect: { input: target.extend({ host: hostname }), output: detail },
  post: { input: comment.extend({ host: hostname }), output: note },
  worktree: {
    input: z.object({ path: z.string().min(1).max(4096), host: hostname }),
    output: z.object({
      repo: z.string().nullable(), branch: z.string().nullable(), key: z.string(),
      trees: z.array(z.object({ key: z.string(), name: z.string(), branch: z.string().nullable() })),
      branches: z.array(z.object({ name: z.string(), lastCommitAt: z.number() })),
    }),
  },
});

export type Target = z.infer<typeof target>;
export type Entry = z.infer<typeof entry>;
export type Detail = z.infer<typeof detail>;
export type Feed = z.infer<typeof api.feed.output>;
export type Remote = z.infer<typeof remote>;
export type Checkout = z.infer<typeof checkout>;
export type Note = z.infer<typeof note>;
export type Analysis = z.infer<typeof analysis>;
export type SavedItem = z.infer<typeof savedItem>;

export const targetKey = ({ projectId, kind, iid }: Target) => `${projectId}:${kind === "mr" ? "mr" : "issue"}:${iid}`;
export const threadLinksTag = (threadId: string) => "thread-link:" + threadId;
export const linkedChatsTag = (item: Target) => "item-links:" + targetKey(item);
