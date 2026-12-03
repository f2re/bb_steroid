import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSessionExplanationPrompt, representativeFiles, MAX_SESSION_DIFFS } from "./session-prompt.ts";

const file = (path: string) => ({ path, status: "modified" as const, count: 1, added: 3, deleted: 0 });

test("session review includes explicit scope, file inventory and patch coverage", () => {
  const prompt = buildSessionExplanationPrompt({
    index: { partial: true, files: [file("ui/panel.ts"), file("tools/deploy.sh")] },
    histories: [{ path: "ui/panel.ts", changes: [{ ...file("ui/panel.ts"), patch: "@@ -1,0 +1 @@\n+newPanel()" }], partial: false }],
    requests: ["Keep the work within the UI."],
    context: "No deployment changes.",
    messages: [],
    workspaceRules: "Tools require a separate request.",
    configuredRules: "Operations owns tools/.",
  });
  const actual = JSON.parse(prompt.split("Evidence (JSON):\n")[1]);
  assert.deepEqual(actual.coverage, { observedFiles: 2, listedFiles: 2, filesWithExcerpts: 1, incompleteHistory: true });
  assert.equal(actual.userContext, "No deployment changes.");
  assert.equal(actual.configuredResponsibilityRules, "Operations owns tools/.");
  assert.equal(actual.files[1].path, "tools/deploy.sh");
  assert.match(prompt, /why the change was made only when the evidence supplies a reason/);
  assert.match(prompt, /A change in another directory.*does not prove a violation/);
  assert.match(prompt, /do not claim they did not exist or were never run/);
});

test("large sessions distribute diff inspection across directories", () => {
  const files = Array.from({ length: 48 }, (_, i) => file(`ui/file-${i}.ts`));
  const selected = representativeFiles([...files, file("tools/check.sh"), file("server/index.ts")]);
  assert.equal(selected.length, MAX_SESSION_DIFFS);
  assert.deepEqual(selected.slice(0, 4).map(({ path }) => path), ["ui/file-0.ts", "tools/check.sh", "server/index.ts", "ui/file-1.ts"]);
});
