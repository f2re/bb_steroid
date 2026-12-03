import type { PluginComposerApi } from "@get-bb/plugin-sdk/app";

export interface CommentTarget {
  selectedText: string;
  composer: PluginComposerApi | null;
}

interface StoreState {
  target: CommentTarget | null;
}

type Listener = () => void;

let state: StoreState = {
  target: null,
};

const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeCommentStore(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCommentStoreSnapshot(): StoreState {
  return state;
}

export function openCommentTarget(target: CommentTarget): void {
  state = { target };
  emit();
}

export function closeCommentTarget(expected: CommentTarget): void {
  if (state.target !== expected) return;
  state = { target: null };
  emit();
}

export function formatQuotedComment(selectedText: string, comment: string): string {
  const quoteLines = selectedText
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");
  const cleanComment = comment.trim();
  return cleanComment ? `${quoteLines}\n\n${cleanComment}` : quoteLines;
}
