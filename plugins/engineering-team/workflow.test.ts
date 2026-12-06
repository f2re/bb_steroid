import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { workflowSource } from "./workflow.ts";

const plan = { decision: "Existing entry point", rationale: "One caller contract", scope: ["src/task.ts"],
  criteria: ["The entry point returns the verified value"], assignment: "Implement", baseline: [], blocker: "" };
const implementation = { result: "Changed entry point", rationale: "Same contract", files: ["src/task.ts"], checks: ["npm test"], blocker: "" };
const audit = { verdict: "accepted", rationale: "Verified the actual behavior", findings: [],
  checks: [{ check: "npm test", status: "passed", evidence: "Expected behavior reproduced" }] };

async function simulate(mode: "implement" | "audit", replies: unknown[]) {
  const steps: string[] = [];
  const body = workflowSource.slice(workflowSource.indexOf("\n") + 1);
  const result = await runInNewContext("(async()=>{" + body + "})()", {
    args: { task: "Test", mode }, phase() {}, log() {}, budget: () => ({ maxAgentCalls: 5 }),
    agent: async (_prompt: string, { label }: { label: string }) => {
      steps.push(label);
      assert.ok(replies.length);
      return replies.shift();
    },
  });
  assert.equal(replies.length, 0);
  return { steps, result };
}
test("hands confirmed defects back once and runs independent acceptance again", async () => {
  const { steps, result } = await simulate("implement", [plan, implementation,
    { ...audit, verdict: "needs_changes", findings: ["Wrong status"] }, implementation, audit]);
  assert.deepEqual(steps, ["Архитектор", "Программист", "Аудитор", "Программист · исправление", "Аудитор · повторно"]);
  assert.equal(result.verdict, "accepted");
});
test("an audit never dispatches a programmer or accepts without verification", async () => {
  const { steps, result } = await simulate("audit", [plan, { ...audit, checks: [] }]);
  assert.deepEqual(steps, ["Архитектор", "Аудитор"]);
  assert.equal(result.verdict, "blocked");
});
