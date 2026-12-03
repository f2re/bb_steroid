import assert from "node:assert/strict";
import { test } from "node:test";
import { countPatchLines, sumLineCounts } from "./line-counts.ts";

test("counts only hunk lines, including code that resembles diff headers", () => {
  const patch = [
    "diff --git a/a.ts b/a.ts",
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -1,2 +1,2 @@",
    "--- actual removed content",
    "  context",
    "+++ actual added content",
    "@@ -6,0 +7,2 @@",
    "+one",
    "+two",
    "\\ No newline at end of file",
    "",
  ].join("\n");
  assert.deepEqual(countPatchLines(patch), { added: 3, deleted: 1 });
});

test("preserves a verified zero and distinguishes missing and incomplete patches", () => {
  const added = countPatchLines("@@ -0,0 +1 @@\n+line\n");
  assert.deepEqual(added, { added: 1, deleted: 0 });
  assert.deepEqual(sumLineCounts(added, countPatchLines("@@ -1 +0,0 @@\n-line\n")), {
    added: 1, deleted: 1,
  });
  assert.equal(countPatchLines("@@ -1 +1 @@\n"), null);
  assert.equal(countPatchLines("@@ -1 +1 @@\n+missing deletion\n"), null);
  assert.equal(countPatchLines("@@ -1 +1,2 @@\n-before\n+after\n"), null);
  assert.equal(countPatchLines("Binary files a/file and b/file differ"), null);
  assert.equal(sumLineCounts(added, countPatchLines(null)), null);
});
