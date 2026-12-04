import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const fileChange = z.object({
  path: z.string(),
  status: z.enum(["added", "deleted", "modified"]),
  patch: z.string().nullable(),
});
export type FileChange = z.infer<typeof fileChange>;

export const reviewSchema = z.object({
  summary: z.string().trim().min(1).max(520),
  comments: z.array(z.object({
    file: z.number().int().positive(),
    reason: z.string().trim().min(1).max(440),
  })).max(40),
});
export type Review = z.infer<typeof reviewSchema>;

export const reportSchema = z.object({
  phase: z.enum(["working", "ready", "failed"]),
  partial: z.boolean(),
  review: reviewSchema.nullable(),
  files: z.array(fileChange),
});
export type Report = z.infer<typeof reportSchema>;

const reportFile = fileChange.extend({
  lines: z.object({ added: z.number().int().nonnegative(), deleted: z.number().int().nonnegative() }).nullable(),
});
const displayedReport = reportSchema.extend({
  projectName: z.string().nullable(),
  files: z.array(reportFile),
});
export type ReportFile = z.infer<typeof reportFile>;

export const reportTag = (threadId: string, messageId: string) => "report:" + threadId + ":" + messageId;

export const reportContract = defineRpcContract({
  report: {
    input: z.object({ threadId: z.string().min(1).max(180), messageId: z.string().min(1).max(360) }),
    output: displayedReport.nullable(),
    tags: ({ threadId, messageId }) => [reportTag(threadId, messageId)],
  },
});

const record = z.object({
  path: z.string(),
  fingerprint: z.string(),
  text: z.string().nullable(),
});
export const snapshotSchema = z.object({
  git: z.boolean(),
  head: z.string().regex(/^[0-9a-f]{40,64}$/).nullable(),
  incomplete: z.boolean(),
  files: z.array(record),
});
export type Snapshot = z.infer<typeof snapshotSchema>;
export type FileState = z.infer<typeof record>;

export const hostContract = defineRpcContract({
  snapshot: {
    input: z.object({ root: z.string() }),
    output: snapshotSchema,
  },
  changes: {
    input: z.object({ root: z.string(), before: snapshotSchema }),
    output: z.object({ files: z.array(fileChange), partial: z.boolean() }),
  },
});
