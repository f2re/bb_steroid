import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const target = z.object({
  threadId: z.string().min(1).max(180),
  path: z.string().min(1).max(4096).nullable(),
});

const explanation = z.object({
  workerId: z.string(),
  model: z.string(),
  phase: z.enum(["waiting", "ready", "failed"]),
  markdown: z.string().nullable(),
  progress: z.object({ completed: z.number(), total: z.number() }).optional(),
  chatId: z.string().nullable().optional(),
});

export const quick = defineRpcContract({
  requestExplanation: {
    input: target.extend({
      providerId: z.string().min(1).max(200),
      model: z.string().min(1).max(200),
      reasoningLevel: z.string().max(80).nullable(),
      serviceTier: z.string().max(80).nullable(),
      context: z.string().trim().max(4000),
    }),
    output: explanation,
  },
  explanation: {
    input: target.extend({ workerId: z.string().min(1).max(180) }),
    output: explanation,
  },
});

export type Explanation = z.infer<typeof explanation>;
