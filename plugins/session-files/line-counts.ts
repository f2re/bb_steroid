import { parsePatch } from "diff";

export type LineCounts = { added: number; deleted: number };

export function countPatchLines(patch: string | null | undefined): LineCounts | null {
  if (!patch) return null;
  try {
    const parts = parsePatch(patch);
    const hunks = parts[0]?.hunks;
    const ranges = [...patch.matchAll(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)];
    // jsdiff tolerates an implicit one-line range with no body. Reject it here,
    // since a missing line cannot be counted as a verified zero.
    if (parts.length !== 1 || !hunks?.length ||
        hunks.length !== ranges.length || hunks.some(({ oldLines, newLines }, index) =>
          oldLines !== Number(ranges[index][1] ?? 1) || newLines !== Number(ranges[index][2] ?? 1))) return null;
    const counts = { added: 0, deleted: 0 };
    for (const { lines } of hunks) {
      for (const line of lines) {
        if (line.startsWith("+")) counts.added++;
        if (line.startsWith("-")) counts.deleted++;
      }
    }
    return counts;
  } catch {
    return null;
  }
}

export function sumLineCounts(total: LineCounts | null, patch: LineCounts | null): LineCounts | null {
  if (!total || !patch) return null;
  return { added: total.added + patch.added, deleted: total.deleted + patch.deleted };
}
