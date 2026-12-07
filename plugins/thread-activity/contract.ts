import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const api = defineRpcContract({
  activity: {
    input: z.object({ ids: z.array(z.string().regex(/^thr_[\w-]+$/)).max(150) }),
    output: z.record(z.string(), z.object({ timestamps: z.array(z.number()), replyAt: z.number(), olderThan: z.number().optional() })),
    tags: ({ ids }) => ids,
  },
});
