import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const thread = z.object({ threadId: z.string().min(1).max(180) });
export const file = z.object({
  path: z.string().min(1).max(4096),
  status: z.enum(["added", "deleted", "modified"]),
  patch: z.string().nullable(),
});
export const index = z.object({
  partial: z.boolean(),
  files: z.array(file.omit({ patch: true }).extend({
    count: z.number().int().positive(),
    added: z.number().int().nonnegative().nullable().default(null),
    deleted: z.number().int().nonnegative().nullable().default(null),
  })),
});
export type SessionIndex = z.infer<typeof index>;
export const fileHistory = z.object({ changes: z.array(file), partial: z.boolean() });
export type Change = z.infer<typeof file>;
const review = z.object({
  id: z.string(),
  path: z.string(),
  model: z.string(),
  includeTask: z.boolean(),
  hasContext: z.boolean(),
});
export type Review = z.infer<typeof review>;

export const api = defineRpcContract({
  session: {
    input: thread,
    output: index.extend({ review: review.nullable(), active: z.boolean() }),
    tags: ({ threadId }) => [threadId],
  },
  file: {
    input: thread.extend({ path: file.shape.path }),
    output: fileHistory,
    tags: ({ threadId }) => [threadId],
  },
});
