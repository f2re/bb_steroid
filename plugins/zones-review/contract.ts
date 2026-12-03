import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const thread = z.object({ threadId: z.string().min(1).max(180) });
const path = z.string().min(1).max(4096);
const ref = thread.extend({ messageId: z.string().min(1).max(360) });
export const trigger = ref.extend({
  happenedAt: z.number().int().nonnegative(),
  request: z.string().max(4000),
  answer: z.string().max(4000),
});
export type Trigger = z.infer<typeof trigger>;

export const capturedReport = z.object({
  partial: z.boolean(),
  files: z.array(z.object({ path, status: z.string(), patch: z.string().nullable() })),
}).nullable();
export type Change = NonNullable<z.infer<typeof capturedReport>>["files"][number] & {
  recordedEdits?: { count: number; incomplete: boolean; excerpts: { status: string; patch: string }[] };
};

const commit = z.object({ sha: z.string(), author: z.string(), date: z.string(), subject: z.string() });
export const historyFile = z.object({
  path,
  status: z.enum(["found", "empty", "unavailable"]),
  commits: z.array(commit),
});
export type HistoryFile = z.infer<typeof historyFile>;

const fileResult = z.object({
  path,
  zone: z.string().nullable(),
  owner: z.string().nullable().optional(),
  verdict: z.enum(["inside", "outside", "uncertain"]),
  rule: z.string().nullable(),
  reason: z.string(),
  history: historyFile,
});
export type FileResult = z.infer<typeof fileResult>;

export const audit = z.object({
  messageId: ref.shape.messageId,
  happenedAt: z.number(),
  scope: z.enum(["turn", "session"]).optional(),
  phase: z.enum(["queued", "running", "ready", "partial", "failed"]),
  agent: z.string().nullable(),
  configured: z.boolean(),
  partialInput: z.boolean(),
  overview: z.string().optional(),
  files: z.array(fileResult),
});
export type Audit = z.infer<typeof audit>;

export const historyContract = defineRpcContract({
  history: {
    input: z.object({ workspace: z.string(), paths: z.array(path).max(24) }),
    output: z.array(historyFile),
  },
});

export const api = defineRpcContract({
  scopeForSession: { input: z.object({}), output: z.object({ rules: z.string().max(12_000) }) },
  enqueue: { input: trigger, output: z.object({ accepted: z.boolean() }) },
  recent: {
    input: thread, output: z.array(audit),
    tags: ({ threadId }) => [threadId],
  },
  checkLatest: { input: thread, output: z.object({ accepted: z.boolean() }) },
  checkSession: { input: thread, output: z.object({ state: z.enum(["queued", "running"]) }) },
});
