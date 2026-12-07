import assert from "node:assert/strict";
import { test } from "node:test";
import { activityIndicator, day, retention, summarizeMessages } from "./activity.ts";

const now = 1_900_000_000_000;
const message = (role: string, createdAt: number, turnId?: string, initiator = "user") =>
  ({ kind: "conversation", role, createdAt, turnId, initiator });

test("counts human messages and one final reply per completed turn", () => {
  const messages = summarizeMessages([
    message("user", now - 5),
    message("assistant", now - 4, "completed"),
    message("assistant", now - 3, "completed"),
    message("user", now - 2, undefined, "system"),
    message("assistant", now - 1, "running"),
  ], new Set(["completed"]));
  assert.deepEqual(messages, { timestamps: [now - 3, now - 5], replyAt: now - 3 });
  assert.equal(activityIndicator(messages, now, true)?.ready, true);
  assert.equal(activityIndicator(messages, now, false)?.ready, false);
});

test("a new unanswered prompt clears readiness independently of activity", () => {
  const messages = summarizeMessages([
    message("user", now - 4), message("assistant", now - 3, "previous"), message("user", now),
  ], new Set(["previous"]));
  assert.equal(activityIndicator(messages, now, true)?.level, 3);
  assert.equal(activityIndicator(messages, now, true)?.ready, false);
});

test("counts messages aged under one day and hides quiet threads after a week", () => {
  const messages = { timestamps: [now, now - 1, now - day], replyAt: now };
  assert.equal(activityIndicator(messages, now, true)?.level, 2);
  assert.equal(activityIndicator(messages, now + day, true)?.fresh, false);
  assert.equal(activityIndicator(messages, now + day, true)?.ready, false);
  assert.equal(activityIndicator(messages, now + retention, true), null);
});
