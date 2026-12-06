import { useEffect, useRef, useState } from "react";
import {
  experimental_Icon as Icon, experimental_useRpcMutation as useMutation, useComposer,
  type ComposerSendMenuItem,
} from "@get-bb/plugin-sdk/app";
import { api, type PermissionConflict } from "./contract.ts";
import { PermissionNotice } from "./permission-notice.tsx";

export const sendPopupId = "engineering-team-send-choice";
const label = "Куда отправить";

export const sendMenuItem: ComposerSendMenuItem = {
  id: "send-route", label, icon: "Workflow",
  description: "В текущий чат или инженерной команде",
  disabled: (composer) => composer.scope.kind !== "thread" || !composer.scope.environmentId,
  run: ({ composer }) => { composer.experimental_openPopup(sendPopupId); },
};

export function ComposerSendButton() {
  const composer = useComposer();
  if (composer.scope.kind !== "thread" || !composer.scope.environmentId) return null;
  return <button type="button" className="et-send-route" aria-haspopup="dialog"
    title={label} onClick={() => composer.experimental_openPopup(sendPopupId)}>
    <Icon name="Workflow" aria-hidden="true" />
    <span>{label}</span>
  </button>;
}

export function ComposerSendChoice() {
  const composer = useComposer();
  const { mutate } = useMutation({ contract: api, method: "start" });
  const [pending, setPending] = useState<"chat" | "team" | null>(null);
  const [feedback, setFeedback] = useState("");
  const [conflict, setConflict] = useState<PermissionConflict | null>(null);
  const sending = useRef(false);
  const mounted = useRef(false);
  const task = composer.text.trim();
  const teamBlocked = composer.isRunning ? "Дождитесь завершения текущего хода."
    : composer.attachmentCount > 0 || composer.draft.mentions.length > 0
      ? "Команда принимает текст без вложений и упоминаний."
      : task.length > 6000 ? "Сократите задачу до 6000 символов."
        : composer.isSubmittingBlocked ? composer.submittingBlockedReason ?? "Введите задачу."
          : "Запустить разработку и независимую приёмку.";
  const canSendTeam = !composer.isRunning && !composer.isSubmittingBlocked && task.length > 0 && task.length <= 6000
    && composer.attachmentCount === 0 && composer.draft.mentions.length === 0;
  const busy = pending !== null || composer.isSubmitting;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function send(route: "chat" | "team", useChatModel = false) {
    const { scope, draft } = composer;
    if (scope.kind !== "thread" || !scope.environmentId || busy || sending.current
      || composer.isSubmittingBlocked || (route === "team" && !canSendTeam)) return;
    sending.current = true;
    setPending(route);
    setFeedback("");
    setConflict(null);
    try {
      if (route === "chat") {
        await composer.submit();
      } else {
        const result = await mutate({ threadId: scope.threadId, task, mode: "implement", useChatModel });
        if ("conflict" in result) {
          setConflict(result);
          return;
        }
        if (result.reused) {
          setFeedback("Команда уже работает над задачей в этом чате. Черновик сохранён.");
          return;
        }
        composer.replace((current) => current === draft ? { text: "", mentions: [] } : current);
      }
      if (mounted.current) composer.experimental_closePopup();
    } catch {
      setFeedback(route === "chat" ? "Не удалось отправить сообщение." : "Не удалось запустить команду. Черновик сохранён.");
    } finally {
      sending.current = false;
      setPending(null);
    }
  }

  return <div className="et-send-choice">
    <button type="button" disabled={busy || composer.isSubmittingBlocked} onClick={() => void send("chat")}>
      <strong>В чат</strong><span>Обычное сообщение в текущем чате.</span>
    </button>
    <button type="button" disabled={busy || !canSendTeam} onClick={() => void send("team")}>
      <strong>Инженерной команде</strong><span>{teamBlocked}</span>
    </button>
    {pending && <p role="status">{pending === "chat" ? "Отправляем сообщение…" : "Запускаем команду…"}</p>}
    {feedback && <p role="status">{feedback}</p>}
    {conflict && <PermissionNotice conflict={conflict} disabled={busy || !canSendTeam}
      onFallback={() => void send("team", true)} />}
  </div>;
}
