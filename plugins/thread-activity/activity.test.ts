import assert from "node:assert/strict";
import { test } from "node:test";
import { rankActivity, retention } from "./activity.ts";

const now = 1_900_000_000_000;
const minute = 60_000;

test("the newest chat gets four dots and recedes when another chat is opened", () => {
  const first = ["first", now - minute] as const;
  assert.equal(rankActivity([first], now).get("first")?.level, 4);
  const ranked = rankActivity([first, ["new", now]], now);
  assert.equal(ranked.get("new")?.level, 4);
  assert.equal(ranked.get("first")?.level, 3);
});

test("time takes the same thread from green to grey and eventually hides it", () => {
  const history = [["chat", now]] as const;
  assert.equal(rankActivity(history, now + 15 * minute).get("chat")?.level, 3);
  assert.equal(rankActivity(history, now + 120 * minute).get("chat")?.level, 2);
  assert.equal(rankActivity(history, now + 1440 * minute).get("chat")?.level, 1);
  assert.equal(rankActivity(history, now + retention).has("chat"), false);
});
