import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readGitHistory } from "./history.ts";
import { parseAnswer } from "./prompt.ts";

test("Git authors come from commits attached to the recorded file", async (t) => {
  const repo = await mkdtemp(join(tmpdir(), "bb-zone-test-"));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.name", "Previous Author");
  git("config", "user.email", "author@example.invalid");
  await writeFile(join(repo, "example.ts"), "export const n = 1;\n");
  git("add", "example.ts");
  git("commit", "-qm", "Initial example");
  await writeFile(join(repo, "example.ts"), "export const n = 2;\n");
  git("add", "example.ts");
  git("-c", "user.name=Another Author", "commit", "-qm", "Update example");
  await writeFile(join(repo, "example.ts"), "export const n = 3;\n");
  const [known, untracked, excluded] = await readGitHistory(repo, ["example.ts", "untracked.ts", ".env"], AbortSignal.timeout(5000));
  assert.deepEqual(known.commits.map(({ author, subject }) => [author, subject]), [["Another Author", "Update example"], ["Previous Author", "Initial example"]]);
  assert.equal(known.status, "found");
  assert.equal(untracked.status, "empty");
  assert.equal(excluded.status, "unavailable");
});

test("an unsubstantiated crossing remains uncertain and assignments cannot omit files", () => {
  const file = { file: 1, zone: "UI", verdict: "outside", rule: null, reason: "Причина не установлена" };
  assert.equal(parseAnswer(JSON.stringify({ files: [file] }), 1)[0].verdict, "uncertain");
  assert.throws(() => parseAnswer(JSON.stringify({ files: [file] }), 2));
});
