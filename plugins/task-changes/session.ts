import { z } from "zod";
import { fileChange } from "./contract.ts";

const item = fileChange.pick({ path: true, status: true });
const indexOutput = z.object({
  partial: z.boolean(),
  files: z.array(item.extend({ count: z.number().int().positive() })),
});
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

const MAX_TURNS = 120;
export const MAX_SESSION_FILES = 2000;
const MAX_PATCH_CHARS = 340_000;

export const sessionParts = `
  SELECT rowid, data FROM reports WHERE thread_id = ? ORDER BY rowid DESC LIMIT ${MAX_TURNS}
`;
export const sessionStats = `
  SELECT count(*) AS count, max(json_extract(data, '$.partial')) AS hasPartial
  FROM (SELECT data FROM reports WHERE thread_id = ? ORDER BY rowid DESC LIMIT ${MAX_TURNS + 1})
`;
export const indexQuery = `
  WITH changes AS (
    SELECT report.rowid AS turn, json_extract(edit.value, '$.path') AS path,
           json_extract(edit.value, '$.status') AS status
    FROM (${sessionParts}) AS report, json_each(report.data, '$.files') AS edit
  ), ranked AS (
    SELECT path, status, count(*) OVER (PARTITION BY path) AS count,
           row_number() OVER (PARTITION BY path ORDER BY turn DESC) AS position
    FROM changes
  )
  SELECT path, status, count FROM ranked WHERE position = 1
  ORDER BY path LIMIT ${MAX_SESSION_FILES}
`;
export const fileQuery = `
  SELECT json_extract(edit.value, '$.path') AS path,
         json_extract(edit.value, '$.status') AS status,
         json_extract(edit.value, '$.patch') AS patch
  FROM (${sessionParts}) AS report, json_each(report.data, '$.files') AS edit
  WHERE json_extract(edit.value, '$.path') = ?
  ORDER BY report.rowid DESC
`;

export function hasPartial(stats: { count: number; hasPartial: number | null }) {
  return stats.count > MAX_TURNS || stats.hasPartial === 1;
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
