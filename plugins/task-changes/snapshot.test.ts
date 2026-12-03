import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { changes, recordedEditPath, snapshot } from "./snapshot.ts";

const signal = new AbortController().signal;

async function folder(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "bb-task-changes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("personal workspace compares file versions and excludes credential files", async (t) => {
  const root = await folder(t);
  const outside = await folder(t);
  await writeFile(join(outside, "private.txt"), "external");
  await symlink(join(outside, "private.txt"), join(root, "external.txt"));
  await writeFile(join(root, "старый.txt"), "old\n");
  await writeFile(join(root, "same.txt"), "same\n");
  await writeFile(join(root, ".env"), "placeholder\n");
  const before = await snapshot(root, signal);
  assert.equal(before.git, false);

  await writeFile(join(root, "новый.txt"), "added\n");
  await rm(join(root, "старый.txt"));
  await writeFile(join(root, ".env"), "placeholder changed\n");
  const result = await changes(root, before, signal);
  assert.equal(result.partial, false);
  assert.deepEqual(result.files.map(({ path, status }) => [path, status]), [
    ["новый.txt", "added"], ["старый.txt", "deleted"],
  ]);
  assert.match(result.files[0].patch!, /\+added/);
  assert.match(result.files[1].patch!, /-old/);
});

test("git compares working files and commits against the start of this task", async (t) => {
  const root = await folder(t);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "BB Test");
  await writeFile(join(root, "existing.txt"), "committed\n");
  await writeFile(join(root, "other.txt"), "base\n");
  git("add", ".");
  git("commit", "-qm", "initial");
  await writeFile(join(root, "existing.txt"), "before task\n");
  await writeFile(join(root, "unrelated.txt"), "unrelated\n");
  const before = await snapshot(root, signal);
  assert.equal(before.git, true);

  await writeFile(join(root, "existing.txt"), "after task\n");
  await writeFile(join(root, "other.txt"), "new commit\n");
  git("add", "other.txt");
  git("commit", "-qm", "during task");
  const result = await changes(root, before, signal);
  assert.deepEqual(result.files.map(({ path }) => path), ["existing.txt", "other.txt"]);
  assert.match(result.files[0].patch!, /-before task\n\+after task/);
  assert.match(result.files[1].patch!, /-base\n\+new commit/);
});

test("staged deletion of an already missing file is outside the task", async (t) => {
  const root = await folder(t);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  await writeFile(join(root, "unborn.txt"), "staged\n");
  git("add", ".");
  await rm(join(root, "unborn.txt"));
  const before = await snapshot(root, signal);
  assert.equal(before.head, null);
  git("rm", "--cached", "-q", "unborn.txt");
  assert.deepEqual(await changes(root, before, signal), { files: [], partial: false });
});

test("captured event paths identify files outside the workspace without reading them", () => {
  const workspace = "/home/dev/bb/session";
  assert.equal(recordedEditPath("/home/dev/checkout/editor.cpp", workspace), "/home/dev/checkout/editor.cpp");
  assert.equal(recordedEditPath("/home/dev/bb/session/editor.cpp", workspace), "editor.cpp");
  assert.equal(recordedEditPath("/home/dev/.ssh/config", workspace), null);
  assert.equal(recordedEditPath("/home/dev/checkout/../private", workspace), null);
});
