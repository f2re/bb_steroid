import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import {
  experimental_VoiceInputTextarea as VoiceInputTextarea,
  useBbContext,
  useComposers,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { applyComment } from "@/lib/apply-comment";
import {
  closeCommentTarget,
  formatQuotedComment,
  getCommentStoreSnapshot,
  subscribeCommentStore,
} from "@/lib/comment-store";

function resolveTargetComposer(
  explicit: PluginComposerApi | null,
  composers: readonly PluginComposerApi[],
  threadId: string | null,
): PluginComposerApi | null {
  if (explicit) return explicit;
  if (threadId) {
    const byThread = composers.find(
      (item) => item.scope.kind === "thread" && item.scope.threadId === threadId,
    );
    if (byThread) return byThread;
  }
  const anyThread = composers.find((item) => item.scope.kind === "thread");
  return anyThread ?? composers[0] ?? null;
}

export function ChatCommentsOverlay() {
  const { target } = useSyncExternalStore(
    subscribeCommentStore,
    getCommentStoreSnapshot,
  );
  const composers = useComposers();
  const { threadId } = useBbContext();

  const [comment, setComment] = useState("");
  const [voiceActive, setVoiceActive] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const applying = useRef(false);

  const activeComposer = useMemo(
    () => (target ? resolveTargetComposer(target.composer, composers, threadId) : null),
    [target, composers, threadId],
  );

  useEffect(() => {
    if (!target) {
      setComment("");
      setVoiceActive(false);
      setSubmitting(false);
      return;
    }
    const frame = requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [target]);

  function dismiss() {
    if (!applying.current && target) closeCommentTarget(target);
  }

  const handleApply = async (sendImmediately: boolean) => {
    if (!target || voiceActive || applying.current) return;
    if (!activeComposer) {
      toast.error("Не удалось открыть поле ввода этой переписки");
      return;
    }
    const cleanComment = comment.trim();
    if (!cleanComment) return;

    applying.current = true;
    setSubmitting(true);
    try {
      const formatted = formatQuotedComment(target.selectedText, cleanComment);
      const result = await applyComment(activeComposer, formatted, sendImmediately, flushSync);
      closeCommentTarget(target);
      if (result !== "sent") activeComposer.focus();
      if (result === "send-failed") {
        // BB retains or restores the draft on failure. A new click in this dialog
        // would insert a second copy, so return the user to the existing draft.
        toast.error("Отправка не удалась. Комментарий остался в черновике.");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(`Не удалось добавить комментарий. ${message}`);
    } finally {
      applying.current = false;
      setSubmitting(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      dismiss();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !event.repeat && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void handleApply(event.shiftKey);
    }
  };

  if (!target) {
    return null;
  }

  const canApply = !voiceActive && !submitting && comment.trim().length > 0 && activeComposer !== null;

  return (
    <div
      data-chat-comments-ui="true"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 p-4 sm:items-center"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          dismiss();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Комментарий к выделению"
        className="w-full max-w-lg rounded-xl border border-border bg-background p-4 shadow-xl"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-medium text-foreground">
            <Icon name="MessageSquare" className="size-4 text-muted-foreground" />
            <span>Замечание по выделению</span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground"
            aria-label="Закрыть"
            disabled={submitting}
            onClick={dismiss}
          >
            <Icon name="X" className="size-4" />
          </Button>
        </div>

        <blockquote className="mb-3 max-h-28 overflow-y-auto rounded-md border-l-2 border-primary/60 bg-muted/40 px-3 py-2 text-xs whitespace-pre-wrap text-muted-foreground">
          {target.selectedText}
        </blockquote>

        <VoiceInputTextarea
          ref={textareaRef}
          value={comment}
          onValueChange={setComment}
          onVoiceInputActiveChange={setVoiceActive}
          onKeyDown={handleKeyDown}
          readOnly={submitting}
          rows={4}
          placeholder="Напишите или надиктуйте замечание для агента..."
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
        />

        <div className="mt-3 flex flex-col gap-2">
          <span className="text-xs text-muted-foreground">
            {voiceActive
              ? "Идёт запись голоса..."
              : "Ctrl+Enter — продолжить · Ctrl+Shift+Enter — отправить"}
          </span>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!canApply}
              onClick={() => void handleApply(false)}
            >
              Добавить и продолжить
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!canApply}
              onClick={() => void handleApply(true)}
            >
              {submitting ? "Отправляем…" : "Добавить и отправить"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
