import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { indexQuery, patchStats } from "./session.ts";

test("the captured file revision changes only for files edited in a new report", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE reports (thread_id TEXT, message_id TEXT, data TEXT)");
    db.function("session_patch_stats", patchStats);
    const insert = db.prepare("INSERT INTO reports VALUES ('chat', ?, ?)");
    const index = db.prepare(indexQuery);
    const edit = (path: string, content: string) => ({
      path, status: "modified", patch: `@@ -1 +1 @@\n-before\n+${content}\n`,
    });
    insert.run("original", JSON.stringify({ files: [edit("a.ts", "one"), edit("b.ts", "two")] }));
    const first = index.all("chat");
    insert.run("empty", JSON.stringify({ files: [] }));
    assert.deepEqual(index.all("chat"), first);
    insert.run("follow-up", JSON.stringify({ files: [edit("b.ts", "new")] }));
    const followUp = index.all("chat");
    assert.deepEqual(followUp[0], first[0]);
    assert.notEqual(followUp[1].revision, first[1].revision);
    assert.equal(followUp[1].count, 2);
  } finally {
    db.close();
  }
});
