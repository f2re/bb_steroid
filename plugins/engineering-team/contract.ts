import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { inheritedRoles, roleModels } from "./models.ts";

export const thread = z.object({ threadId: z.string().regex(/^[\w-]{1,160}$/) });
const id = z.string().regex(/^[\w-]{1,160}$/);
export const launch = thread.extend({ task: z.string().trim().min(1).max(6000), mode: z.enum(["implement", "audit"]),
  useChatModel: z.boolean().optional() });
const started = z.object({ runId: id, status: z.string(), reused: z.boolean().optional() });
const permissionConflict = z.object({
  conflict: z.literal("permission-mode"), permissionMode: z.string(), chatModel: z.string(), roles: inheritedRoles,
});
const run = z.object({ id, status: z.string(), phase: z.string().nullable().default(null),
  error: z.string().max(2000).nullish(),
  createdAt: z.number(), finishedAt: z.number().nullable().default(null) });
const text = z.string().max(1500);
const evidence = z.array(text).max(12);
const result = z.object({
  decision: text.optional(), rationale: text.optional(), criteria: evidence.optional(), scope: evidence.optional(),
  assignment: text.optional(), baseline: evidence.optional(), result: text.optional(), files: evidence.optional(),
  checks: z.array(z.union([text, z.object({
    criterion: z.number().int().min(0).max(12).optional(),
    check: z.string().max(320), status: z.enum(["passed", "failed", "not_run"]), evidence: text,
  })])).max(12).optional(),
  findings: evidence.optional(), blocker: text.optional(), verdict: z.string().optional(),
});
const call = z.object({ index: z.number().int(), label: z.string(), phase: z.string().nullable(), status: z.string(),
  worker: id.nullable(), model: z.string().nullable(), result: result.nullable() });
const detail = z.object({ run, task: z.string(), mode: z.string(), calls: z.array(call), result: result.nullable() });
export const api = defineRpcContract({
  models: { input: z.object({}), output: roleModels, tags: () => ["role-models"] },
  saveModels: { input: roleModels, output: roleModels },
  list: { input: thread, output: z.array(run), tags: ({ threadId }) => [threadId] },
  start: { input: launch, output: z.union([started, permissionConflict]) },
  detail: { input: thread.extend({ runId: id }), output: detail, tags: ({ threadId }) => [threadId] },
  stop: { input: thread.extend({ runId: id }), output: z.object({ stopped: z.boolean() }) },
});
const context = thread.extend({ projectId: id, environmentId: id, serverUrl: z.string().url() });
export const hostApi = defineRpcContract({
  list: { input: context, output: z.array(run) },
  start: { input: context.extend({ ...launch.shape, models: roleModels, inheritedRoles }), output: started },
  detail: { input: context.extend({ runId: id }), output: detail },
  stop: { input: context.extend({ runId: id }), output: z.object({ stopped: z.boolean() }) },
});
export type Run = z.infer<typeof run>;
export type PermissionConflict = z.infer<typeof permissionConflict>;
export type Detail = z.infer<typeof detail>;
export type Result = z.infer<typeof result>;
export const records = { run, detail, result, started };
