import { z } from "zod";
import { parsePatch } from "diff";
import { fileChange } from "./contract.ts";

const item = fileChange.pick({ path: true, status: true });
const indexOutput = z.object({
  partial: z.boolean(),
  files: z.array(item.extend({
    count: z.number().int().positive(),
    added: z.number().int().nonnegative().nullable(),
    deleted: z.number().int().nonnegative().nullable(),
    revision: z.string(),
  })),
});
export type SessionIndex = z.infer<typeof indexOutput>;
export type SessionStats = { count: number; hasPartial: number | null; revision: number | null };
const fileOutput = z.object({
  partial: z.boolean(),
  changes: z.array(fileChange),
});

export const sessionIndex = {
  input: z.object({ threadId: z.string().min(1).max(180) }),
  output: indexOutput,
};
export const sessionFile = {
  input: sessionIndex.input.extend({ path: z.string().min(1).max(4096) }),
  output: fileOutput,
};

export const MAX_SESSION_FILES = 2000;
const MAX_PATCH_CHARS = 340_000;

export const sessionParts = `
  SELECT rowid, message_id, data FROM reports WHERE thread_id = ? ORDER BY rowid DESC
`;
export const sessionStats = `
  SELECT count(*) AS count, max(json_extract(data, '$.partial')) AS hasPartial, max(rowid) AS revision
  FROM reports WHERE thread_id = ?
`;
export const indexQuery = `
  WITH changes AS MATERIALIZED (
    SELECT report.rowid AS turn, report.message_id, json_extract(edit.value, '$.path') AS path,
           json_extract(edit.value, '$.status') AS status,
           session_patch_stats(json_extract(edit.value, '$.patch')) AS stats
    FROM (${sessionParts}) AS report, json_each(report.data, '$.files') AS edit
  ), totals AS (
    SELECT path, count(*) AS count,
           CASE WHEN count(stats) = count(*) THEN sum(json_extract(stats, '$.added')) END AS added,
           CASE WHEN count(stats) = count(*) THEN sum(json_extract(stats, '$.deleted')) END AS deleted
    FROM changes GROUP BY path
  ), ranked AS (
    SELECT path, status, message_id, turn,
           row_number() OVER (PARTITION BY path ORDER BY turn DESC) AS position
    FROM changes
  )
  SELECT ranked.path, ranked.status, totals.count, totals.added, totals.deleted,
         'report:' || ranked.message_id || ':' || CAST(ranked.turn AS TEXT) AS revision
  FROM ranked JOIN totals USING (path) WHERE position = 1
  ORDER BY ranked.path LIMIT ${MAX_SESSION_FILES}
`;
export const fileQuery = `
  SELECT json_extract(edit.value, '$.path') AS path,
         json_extract(edit.value, '$.status') AS status,
         json_extract(edit.value, '$.patch') AS patch
  FROM (${sessionParts}) AS report, json_each(report.data, '$.files') AS edit
  WHERE json_extract(edit.value, '$.path') = ?
  ORDER BY report.rowid DESC
`;

export function hasPartial(stats: SessionStats) {
  return stats.hasPartial === 1;
}

export function countPatchLines(patch: unknown) {
  if (typeof patch !== "string" || !patch) return null;
  try {
    const parts = parsePatch(patch);
    const hunks = parts[0]?.hunks;
    const ranges = [...patch.matchAll(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)];
    if (parts.length !== 1 || !hunks?.length ||
        hunks.length !== ranges.length || hunks.some(({ oldLines, newLines }, index) =>
          oldLines !== Number(ranges[index][1] ?? 1) || newLines !== Number(ranges[index][2] ?? 1))) return null;
    let added = 0;
    let deleted = 0;
    for (const { lines } of hunks) {
      for (const line of lines) {
        if (line.startsWith("+")) added++;
        if (line.startsWith("-")) deleted++;
      }
    }
    return { added, deleted };
  } catch {
    return null;
  }
}

export function patchStats(patch: unknown): string | null {
  const counts = countPatchLines(patch);
  return counts ? JSON.stringify(counts) : null;
}

export function boundPatches(changes: z.infer<typeof fileOutput>["changes"], incomplete: boolean) {
  let partial = incomplete;
  let chars = 0;
  for (const edit of changes) {
    if (!edit.patch) continue;
    chars += edit.patch.length;
    if (chars > MAX_PATCH_CHARS) {
      edit.patch = null;
      partial = true;
    }
  }
  return { changes: changes.reverse(), partial };
}
