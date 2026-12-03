import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent } from "react";
import {
  experimental_VoiceInputTextarea as VoiceInputTextarea,
  useBbContext,
  useComposers,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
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

  const handleApply = async (sendImmediately: boolean) => {
    if (!target || voiceActive || submitting) return;
    if (!activeComposer) {
      toast.error("Не найден активный чат-композер для вставки комментария");
      return;
    }
    const cleanComment = comment.trim();
    if (!cleanComment) {
      toast.info("Введите или надиктуйте комментарий");
      return;
    }

    const formatted = formatQuotedComment(target.selectedText, cleanComment);
    setSubmitting(true);
    try {
      activeComposer.insert(formatted, { at: "end", block: true });
      if (sendImmediately) {
        await activeComposer.submit();
      } else {
        activeComposer.focus();
      }
      closeCommentTarget();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(`Не удалось применить комментарий: ${message}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeCommentTarget();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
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
          closeCommentTarget();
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
            onClick={closeCommentTarget}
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
          rows={4}
          placeholder="Напишите или надиктуйте замечание для агента..."
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
        />

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {voiceActive
              ? "Идёт запись голоса..."
              : "Ctrl+Enter — в черновик · Ctrl+Shift+Enter — отправить"}
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={closeCommentTarget}>
              Отмена
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!canApply}
              onClick={() => void handleApply(false)}
            >
              В черновик
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!canApply}
              onClick={() => void handleApply(true)}
            >
              Отправить
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
