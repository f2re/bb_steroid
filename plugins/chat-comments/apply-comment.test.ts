import assert from "node:assert/strict";
import test from "node:test";
import { applyComment } from "./lib/apply-comment.ts";

const comment = "> Фрагмент ответа\n\nУточните причину.";

function mockComposer(initialDraft = "", rejectSend = false) {
  let draft = initialDraft;
  let pendingDraft = draft;
  const sent: string[] = [];

  return {
    composer: {
      insert(text: string) {
        pendingDraft = pendingDraft ? `${pendingDraft}\n\n${text}` : text;
      },
      async submit() {
        assert.ok(draft.trim(), "Submit must see the committed draft");
        sent.push(draft);
        if (rejectSend) throw new Error("Send failed");
        draft = "";
      },
    },
    commit(insert: () => void) {
      insert();
      draft = pendingDraft;
    },
    get draft() {
      return draft;
    },
    sent,
  };
}

test("continue appends the quote and preserves the existing draft", async () => {
  const state = mockComposer("Мой черновик");

  assert.equal(await applyComment(state.composer, comment, false, state.commit), "added");
  assert.equal(state.draft, `Мой черновик\n\n${comment}`);
  assert.deepEqual(state.sent, []);
});

test("send commits the quote before submitting to an empty composer", async () => {
  const state = mockComposer();

  assert.equal(await applyComment(state.composer, comment, true, state.commit), "sent");
  assert.deepEqual(state.sent, [comment]);
  assert.equal(state.draft, "");
});

test("a rejected submission leaves a single copy ready to resend", async () => {
  const state = mockComposer("", true);

  assert.equal(await applyComment(state.composer, comment, true, state.commit), "send-failed");
  assert.deepEqual(state.sent, [comment]);
  assert.equal(state.draft, comment);
});
