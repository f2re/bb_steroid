import assert from "node:assert/strict";
import { test } from "node:test";
import type { Entry } from "./contract.ts";
import { orderedWork, workTone } from "./work-items.ts";

const entry = (iid: number, overrides: Partial<Entry> = {}): Entry => ({
  iid, projectId: 3, kind: "issue", project: "team/project", title: "Work", url: "", state: "opened",
  reasons: [], pending: false, note: null, updatedAt: "2026-08-01", branch: null, sourceProjectId: null,
  targetBranch: null, completed: 0, tasks: 0, ...overrides,
});

test("shows current work, keeps real links first, and excludes old mentions and closed work", () => {
  const assigned = entry(1, { reasons: ["Назначено мне"] });
  const mr = entry(1, { kind: "mr", reasons: ["Мой МР"], state: "conflict" });
  const question = entry(2, { reasons: ["Обратились ко мне"], pending: true });
  const oldMention = entry(3, { reasons: ["Упомянули меня"] });
  const merged = entry(4, { kind: "mr", reasons: ["Мой МР"], state: "merged" });
  const projectOnly = entry(5, { reasons: ["Проект"] });
  const previousAssignment = entry(6, { reasons: ["Было назначение"], pending: true });
  assert.deepEqual(orderedWork([oldMention, question, merged, mr, assigned, projectOnly, previousAssignment], [assigned]), [assigned, mr, question]);
  assert.equal(workTone(mr), "danger");
  assert.equal(workTone(question), "attention");
});
