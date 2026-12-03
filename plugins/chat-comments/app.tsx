import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { ChatCommentsOverlay } from "@/components/comment-overlay";
import { openCommentTarget } from "@/lib/comment-store";

function isEditableOrIgnoredTarget(node: Node | null): boolean {
  if (!node) return true;
  const element = node instanceof Element ? node : node.parentElement;
  if (!element) return true;
  return Boolean(
    element.closest(
      'textarea, input, select, [contenteditable="true"], [role="dialog"], [data-chat-comments-ui="true"]',
    ),
  );
}

function getSelectedChatText(): string | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }
  const text = selection.toString().trim();
  if (!text) return null;
  if (
    isEditableOrIgnoredTarget(selection.anchorNode) ||
    isEditableOrIgnoredTarget(selection.focusNode)
  ) {
    return null;
  }
  return text;
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "chat-comments-overlay",
    component: ChatCommentsOverlay,
  });

  app.slots.messageAction({
    id: "comment-selection",
    title: "Комментировать",
    icon: "MessageSquare",
    run: ({ message, selectedText, composer }) => {
      const text = selectedText?.trim() || message.text.trim();
      if (!text) {
        toast.info("Сообщение пустое — нечего комментировать");
        return;
      }
      openCommentTarget({
        selectedText: text,
        composer,
      });
    },
  });

  app.commands.register({
    id: "comment-current-selection",
    title: "Chat Comments: прокомментировать выделение",
    defaultShortcut: { key: "k", mod: true, shift: true },
    run: () => {
      const selectedText = getSelectedChatText();
      if (!selectedText) {
        toast.info("Сначала выделите текст в чате");
        return;
      }
      openCommentTarget({
        selectedText,
        composer: null,
      });
    },
  });
});
