import assert from "node:assert/strict";
import { test } from "node:test";
import { recordedFilePath } from "./paths.ts";

test("journal edits preserve the identity of an external checkout", () => {
  const root = "/home/dev/bb/workspace";
  assert.equal(recordedFilePath("/home/dev/projects/timeline/editor.cpp", root), "/home/dev/projects/timeline/editor.cpp");
  assert.equal(recordedFilePath("/home/dev/bb/workspace/src/editor.cpp", root), "src/editor.cpp");
  assert.equal(recordedFilePath("/home/dev/bb/workspace-other/src/editor.cpp", root), "/home/dev/bb/workspace-other/src/editor.cpp");
  assert.equal(recordedFilePath("C:\\Projects\\timeline\\editor.cpp", "C:\\BB\\workspace"), "C:/Projects/timeline/editor.cpp");
  assert.equal(recordedFilePath("c:\\bb\\workspace\\src\\editor.cpp", "C:\\BB\\Workspace"), "src/editor.cpp");
});

test("accepting journal paths still excludes credentials and traversal", () => {
  for (const path of ["/home/dev/.ssh/config", "/work/.env.local", "/work/../secret.txt", "/work/private.pem", "https://example.test/patch"]) {
    assert.equal(recordedFilePath(path, "/home/dev/bb/workspace"), null);
  }
});
