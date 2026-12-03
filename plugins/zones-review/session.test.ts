import assert from "node:assert/strict";
import { test } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { buildConversationEvidence, readSession } from "./session.ts";
import { briefWithoutRecordedEdits, buildPrompt } from "./prompt.ts";

test("uses files across the session and keeps early and recent edits for one file", async () => {
  const file = { path: "ui/panel.ts", status: "modified", count: 6 };
  const calls: string[] = [];
  const bb = {
    sdk: { plugins: {
      async callRpc({ method }: { method: string }) {
        calls.push(method);
        return method === "session" ? { partial: false, files: [file] } : {
          partial: false,
          changes: Array.from({ length: 6 }, (_, index) => ({ ...file, patch: `change-${index}` })),
        };
      },
    } },
  } as unknown as BbPluginApi;

  const service = readSession(bb);
  const signal = new AbortController().signal;
  const index = await service.index("thread", signal);
  const result = await service.details("thread", index.files[0], index.source, signal);
  assert.deepEqual(calls, ["session", "file"]);
  assert.equal(result.recordedEdits?.count, 6);
  assert.equal(result.recordedEdits?.excerpts.at(0)?.patch, "change-0");
  assert.equal(result.recordedEdits?.excerpts.at(-1)?.patch, "change-5");
  assert.equal(result.recordedEdits?.incomplete, true);
});

test("conversation evidence includes original constraints and later instructions", () => {
  const rows = Array.from({ length: 152 }, (_, i) => ({
    messageSeq: i + 1,
    role: i % 2 ? "assistant" as const : "user" as const,
    preview: `message-${i}`,
  }));
  const conversation = buildConversationEvidence(rows, new Map([[1, "Original scope"]]));
  assert.equal(conversation.total, rows.length);
  assert.ok(conversation.omitted > 0);
  assert.equal(conversation.messages.at(0)?.text, "Original scope");
  assert.equal(conversation.messages.at(-1)?.text, "message-151");
  const prompt = buildPrompt({
    rules: "Only UI", trigger: { threadId: "thread", messageId: "session-overview", happenedAt: 1, request: "", answer: "" },
    changes: [], history: [], earlier: [], conversation,
  });
  assert.match(prompt, /later acceptance as prior authorization/);
  assert.match(prompt, /Original scope/);
  assert.match(briefWithoutRecordedEdits(conversation, ""), /Do not report a verified boundary violation or author/);
});
