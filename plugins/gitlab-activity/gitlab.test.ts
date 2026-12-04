import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { targetKey } from "./contract.ts";
import { mergeEntry, post, toEntry } from "./gitlab.ts";

const host = "git.example.org";
const item = {
  project_id: 47, iid: 8, title: "Panel", state: "opened",
  web_url: "https://git.example.org/group/project/-/merge_requests/8", updated_at: "2026-08-01",
};

test("preserves one card for several sources and keeps the pending remark", () => {
  const entry = toEntry(item, "mr", host)!;
  const pending = { ...entry, pending: true, note: "Review", reasons: ["Упомянули меня"] };
  const updated = { ...entry, updatedAt: "2026-08-02", state: "merged", note: "Older history", reasons: ["Мой МР"] };
  const merged = mergeEntry(pending, updated);
  assert.equal(merged.state, "merged");
  assert.equal(merged.pending, true);
  assert.equal(merged.note, "Review");
  assert.deepEqual(new Set(merged.reasons), new Set(["Упомянули меня", "Мой МР"]));
});

test("distinguishes task and MR references; blocks external and credential-bearing URLs", () => {
  assert.equal(targetKey(toEntry({ ...item, issue_type: "task" }, "issue", host)!), "47:issue:8");
  assert.equal(targetKey(toEntry(item, "mr", host)!), "47:mr:8");
  assert.equal(toEntry({ ...item, web_url: "https://outside.example.org/test" }, "mr", host)?.url, "");
  assert.equal(toEntry({ ...item, web_url: "https://user:token@git.example.org/test" }, "mr", host)?.url, "");
});

test("publishes a single comment to the chosen item with the text on stdin", { skip: process.platform === "win32" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bb-glab-test-"));
  const originalPath = process.env.PATH;
  try {
    await writeFile(join(dir, "glab"), `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.join(" ") !== "api --hostname git.example.org --method POST --header Content-Type: application/json --input - projects/47/merge_requests/8/notes") process.exit(3);
const { body } = JSON.parse(fs.readFileSync(0, "utf8"));
console.log(JSON.stringify({ id: 1, author: { id: 1, username: "dev" }, body, created_at: "2026-08-01", system: false }));
`, { mode: 0o700 });
    process.env.PATH = dir + delimiter + originalPath;
    const result = await post(host, { kind: "mr", projectId: 47, iid: 8, body: "Проверено." }, AbortSignal.timeout(5000));
    assert.equal(result.body, "Проверено.");
  } finally {
    process.env.PATH = originalPath;
    await rm(dir, { recursive: true, force: true });
  }
});
