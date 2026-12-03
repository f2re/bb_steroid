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
  files: z.array(file.omit({ patch: true }).extend({ count: z.number().int().positive() })),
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
  start: {
    input: thread.extend({
      path: file.shape.path,
      providerId: z.string().min(1).max(200),
      model: z.string().min(1).max(200),
      reasoningLevel: z.string().max(80).nullable(),
      serviceTier: z.string().max(80).nullable(),
      question: z.string().trim().min(1).max(1600),
      context: z.string().trim().max(4000),
      includeTask: z.boolean(),
    }),
    output: review,
  },
});
