import assert from "node:assert/strict";
import { test } from "node:test";
import { fileLabel } from "./file-label.ts";

test("keeps file names and identifies short folders without exposing absolute paths", () => {
  assert.deepEqual(fileLabel("README.md"), { name: "README.md", folder: "Корень" });
  assert.deepEqual(fileLabel("repo/src/views/radar/Panel.tsx"), { name: "Panel.tsx", folder: "repo/…/views/radar" });
  assert.deepEqual(fileLabel("/home/user/work/repo/radar/Panel.tsx"), { name: "Panel.tsx", folder: "…/repo/radar" });
  assert.deepEqual(fileLabel("C:\\work\\repo\\radar\\Panel.tsx"), { name: "Panel.tsx", folder: "…/repo/radar" });
});
