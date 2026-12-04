import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const target = z.object({
  threadId: z.string().min(1).max(180),
  path: z.string().min(1).max(4096).nullable(),
});

const settings = z.object({
  providerId: z.string().min(1).max(200),
  model: z.string().min(1).max(200),
  reasoningLevel: z.string().max(80).nullable(),
  serviceTier: z.string().max(80).nullable(),
  context: z.string().trim().max(4000),
});
export type ReviewSettings = z.infer<typeof settings>;
export function sameSettings(a: ReviewSettings | undefined, b: ReviewSettings) {
  return a?.providerId === b.providerId && a.model === b.model && a.reasoningLevel === b.reasoningLevel &&
    a.serviceTier === b.serviceTier && a.context === b.context;
}

const explanation = z.object({
  workerId: z.string(),
  model: z.string(),
  phase: z.enum(["waiting", "ready", "failed"]),
  markdown: z.string().nullable(),
  progress: z.object({ completed: z.number(), total: z.number() }).optional(),
  chatId: z.string().nullable().optional(),
  partial: z.boolean().optional(),
  settings: settings.optional(),
});
export const explanationStatus = z.object({
  path: target.shape.path,
  workerId: z.string(),
  phase: z.enum(["waiting", "ready", "failed", "stale"]),
});
export const analysisTag = (threadId: string) => `analysis:${threadId}`;
export const explanationTag = (workerId: string) => `explanation:${workerId}`;

export const quick = defineRpcContract({
  requestExplanation: {
    input: target.extend({
      ...settings.shape,
      useNewSettings: z.boolean().optional(),
    }),
    output: explanation,
  },
  explanation: {
    input: target.extend({ workerId: z.string().min(1).max(180) }),
    output: explanation,
    tags: ({ workerId }) => [explanationTag(workerId)],
  },
});

export type Explanation = z.infer<typeof explanation>;
