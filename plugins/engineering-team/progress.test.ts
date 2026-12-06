import assert from "node:assert/strict";
import { test } from "node:test";
import type { Detail } from "./contract.ts";
import { teamProgress } from "./progress.ts";

const call = (phase: string, status: string, index = 1) => ({
  index, phase, status, label: "", worker: null, model: null, result: null,
});
function run(phase: string, calls: Detail["calls"], task = "Исправить виджет"): Detail {
  return { run: { id: "one", status: "running", phase, createdAt: 0, finishedAt: null }, calls, task, mode: "implement", result: null };
}

test("waits for confirmed worker activity and uses the actual task topic", () => {
  assert.equal(teamProgress(run("Архитектура", [])).caption, "Делегирую задачу архитектору");
  const queued = teamProgress(run("Архитектура", [call("Архитектура", "queued")]));
  assert.equal(queued.speaker, "orchestrator");
  assert.equal(queued.compactCaption, "Делегирую");
  const working = teamProgress(run("Архитектура", [call("Архитектура", "running")]));
  assert.equal(working.caption, "Делегировано архитектору · Думаю над решением");
  assert.equal(working.compactCaption, "Думаю");
  assert.equal(teamProgress(run("Архитектура", [call("Архитектура", "running")], "Уточнить поведение МРЛ")).caption, "Разбираюсь с МРЛ");
});

test("shows the return to the programmer and keeps failed acceptance visible", () => {
  const started = run("Исправление", [call("Приёмка", "succeeded", 3), call("Реализация", "succeeded", 2)]);
  assert.equal(teamProgress(started).returning, true);
  assert.equal(teamProgress(started).caption, "Возвращаю замечания программисту");
  started.calls.push(call("Исправление", "running", 4));
  assert.equal(teamProgress(started).speaker, "programmer");
  assert.equal(teamProgress(started).compactCaption, "На доработку");
  started.run.status = "failed";
  assert.equal(teamProgress(started).roleSteps.find(({ id }) => id === "programmer")?.state, "failed");
});
