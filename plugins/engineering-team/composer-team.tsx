import { useEffect, useId, useRef, useState } from "react";
import {
  experimental_Icon as Icon, experimental_useAppPanel as usePanel, experimental_useRpcQuery as useQuery,
  experimental_useRpcMutation as useMutation, useBbNavigate, useComposer,
} from "@get-bb/plugin-sdk/app";
import { api } from "./contract.ts";
import { isRunning, roleStateText, teamProgress, type Role } from "./progress.ts";
import { useWatchRun } from "./watch-run.ts";
import { roleLabels } from "./models.ts";
import "./composer-team.css";

export const reviewTab = { id: "review", context: { kind: "thread" }, availability: "fixed" } as const;
const speechEmoji = { architect: "💭", programmer: "🛠️", auditor: "🔎" } as const;

function TeamAtComposer({ threadId }: { threadId: string }) {
  const composer = useComposer();
  const panel = usePanel();
  const nav = useBbNavigate();
  const noteId = useId();
  const disclosureId = useId();
  const [selected, select] = useState<Role | null>(null);
  const [started, setStarted] = useState<{ id: string; status: string } | null>(null);
  const [feedback, notify] = useState("");
  const [fault, setFault] = useState(false);
  const [fallback, setFallback] = useState<string | null>(null);
  const sending = useRef(false);
  const disclosure = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const history = useQuery({ contract: api, method: "list", input: { threadId } });
  const latest = started && !history.data?.some(({ id }) => id === started.id) ? started : history.data?.[0];
  const run = useQuery({ contract: api, method: "detail", input: { threadId, runId: latest?.id ?? "none" }, enabled: !!latest });
  const detail = run.data?.run.id === latest?.id ? run.data : undefined;
  const progress = teamProgress(detail);
  const awaiting = !!latest && !detail;
  const active = progress.running || (awaiting && isRunning(latest?.status));
  useWatchRun(latest?.id ?? null, active, run.refetch);
  const { mutate, isPending } = useMutation({ contract: api, method: "start" });
  const task = composer.text.trim();
  const rich = composer.attachmentCount > 0 || composer.draft.mentions.length > 0;
  const disabledReason = composer.isRunning ? "Сначала дождитесь окончания обычного хода в чате."
    : rich ? "Для команды нужен текст без вложений и упоминаний." : task.length > 6000
      ? "Сократите поручение до 6000 символов." : !task ? "Введите задачу в поле сообщения."
        : composer.isSubmittingBlocked ? composer.submittingBlockedReason ?? "Подготовка сообщения ещё не завершена." : "";
  const disabled = isPending || active || awaiting || composer.isSubmitting || !!disabledReason;
  const role = progress.roleSteps.find(({ id }) => id === selected);
  const caption = feedback || (run.error || history.error ? "Не удалось обновить состояние команды."
    : isPending ? "Готовлю запуск команды…" : awaiting ? "Загружаю состояние команды…"
      : !detail && disabledReason ? disabledReason : progress.caption);
  const speaker = !feedback && !awaiting && !isPending && !run.error && !history.error ? progress.speaker : "orchestrator";
  const compactCaption = fallback && !isPending ? "Модели не поддерживают режим чата" :
    active && !awaiting && !run.error && !feedback ? progress.compactCaption
    : !detail && !isPending && !awaiting && !run.error && !history.error && !feedback && disabledReason
      ? (task ? "Запуск недоступен" : "Введите задачу") : caption;
  const verdict = active || isPending || awaiting || feedback || run.error || history.error ? undefined : detail?.result?.verdict;
  useEffect(() => {
    const popup = disclosure.current;
    const button = anchor.current;
    if (!popup) return;
    if (!selected || !button) {
      if (popup.matches(":popover-open")) popup.hidePopover();
      return;
    }
    if (!popup.matches(":popover-open")) popup.showPopover();
    const position = () => {
      const bounds = button.getBoundingClientRect();
      const left = Math.max(8, Math.min(bounds.left, innerWidth - popup.offsetWidth - 8));
      const top = bounds.top - popup.offsetHeight - 5;
      popup.style.left = `${left}px`;
      popup.style.top = `${top >= 8 ? top : Math.min(bounds.bottom + 5, innerHeight - popup.offsetHeight - 8)}px`;
    };
    position();
    popup.focus({ preventScroll: true });
    const observer = new ResizeObserver(position);
    observer.observe(popup);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [selected]);
  const attempt = async () => {
    if (disabled || sending.current) return;
    sending.current = true;
    notify("");
    setFault(false);
    const draft = composer.draft;
    try {
      const result = await mutate({ threadId, task, mode: "implement", useChatModel: !!fallback });
      if ("conflict" in result) {
        setFallback(result.chatModel);
        setFault(true);
        notify(`Режим «${result.permissionMode}» не поддерживают роли: ${result.roles.map(role => roleLabels[role]).join(", ")}. Можно запустить эти роли на ${result.chatModel}.`);
        return;
      }
      setFallback(null);
      setStarted({ id: result.runId, status: result.status });
      select(null);
      if (!result.reused) {
        // A slow launch must not clear newly typed text or newly added attachments.
        try { composer.replace((current) => current === draft ? { text: "", mentions: [] } : current); }
        catch { /* The workflow was started; the editor can have been unmounted. */ }
      }
    } catch {
      setFallback(null);
      setFault(true);
      notify("Не удалось запустить команду. Проверьте модели в её вкладке. Текст сохранён.");
    } finally { sending.current = false; }
  };
  return <section className="et-composer-team" aria-label="Разработка и приёмка" onKeyDown={(event) => {
    if (event.key !== "Escape" || !selected) return;
    event.preventDefault();
    event.stopPropagation();
    select(null);
    anchor.current?.focus();
  }}>
    <div className="et-team-bar">
      <div className="et-team-flow" role="group" aria-label="Роли и передача задачи">
        {progress.roleSteps.map((step, index) => <div className="et-flow-step" key={step.id}>
          {index > 0 && <span className="et-handoff"
            data-active={active && (progress.returning ? step.id === "auditor" : progress.hop === step.id)}
            data-direction={progress.returning && step.id === "auditor" ? "back" : "forward"}
            aria-hidden="true"><Icon name="ChevronRight" /></span>}
          <button type="button" className="et-character" data-role={step.id} data-state={step.state}
            aria-expanded={selected === step.id} aria-controls={selected === step.id ? disclosureId : undefined}
            aria-label={`${step.label}. ${roleStateText[step.state]}`}
            title={`${step.label} · ${roleStateText[step.state]}`} onClick={(event) => {
              anchor.current = event.currentTarget;
              select(selected === step.id ? null : step.id);
            }}>
            <span className="et-avatar"><Icon name={step.icon} aria-hidden="true" />
              {step.state !== "idle" && step.state !== "skipped" && <span className="et-avatar-state" aria-hidden="true">
                <Icon name={step.state === "done" ? "Check" : step.state === "failed" || step.state === "stopped" ? "X" : "Clock"} />
              </span>}
            </span>
          </button>
        </div>)}
      </div>
    <div className="et-caption-row">
      <span className="et-speech" data-role={speaker} data-pending={active || isPending} data-fault={fault || !!run.error || !!history.error}
        data-returning={progress.returning} data-verdict={verdict}
        id={noteId} role="status" title={caption}>
        {progress.returning ? <Icon name="ChevronRight" aria-hidden="true" />
          : active && speaker !== "orchestrator" ? <span className="et-speech-emoji" aria-hidden="true">{speechEmoji[speaker]}</span>
            : <Icon name={verdict === "accepted" ? "Check" : "MessageSquare"} aria-hidden="true" />}
        <span className="et-caption-full">{caption}</span>
        <span className="et-caption-brief">{compactCaption}</span>
      </span>
      {(run.error || history.error) && <button type="button" className="et-team-retry"
        title="Обновить состояние" aria-label="Обновить состояние" onClick={() => {
          void history.refetch().catch(() => {}); if (latest) void run.refetch().catch(() => {});
        }}><Icon name="RefreshCw" aria-hidden="true" /></button>}
    </div>
    <div className="et-team-controls">
      {!active && <button type="button" className="et-team-launch" disabled={disabled} aria-describedby={noteId}
        aria-label={fallback ? "Запустить на модели чата" : "Разработка и приёмка"}
        title={disabledReason || (fallback ? `Запустить несовместимые роли на ${fallback}` : "Разработка и приёмка")}
        onClick={() => void attempt()}>
        <Icon name="Play" aria-hidden="true" />
        <span className="et-launch-full">{isPending ? "Передаём…" : fallback ? "На модели чата" : "Разработка и приёмка"}</span>
        <span className="et-launch-brief">{isPending ? "Запуск…" : fallback ? "Модель чата" : "Команда"}</span>
      </button>}
      <button type="button" className="et-team-inspect" title="Открыть детали команды" aria-label="Открыть детали команды"
        onClick={() => panel.openTab({ tab: reviewTab })}><Icon name="PanelRight" aria-hidden="true" /></button>
    </div>
    </div>
    <div id={disclosureId} ref={disclosure} tabIndex={-1} popover="auto" className="et-role-disclosure"
      aria-label={role?.label} onToggle={(event) => {
        if (!event.currentTarget.matches(":popover-open")) select(null);
      }}>
      {role && <>
      <strong>{role.label}</strong> <span>{roleStateText[role.state]}</span>
      {role.call?.model && <span>{role.call.model}</span>}
      <p>{role.call?.result?.decision || role.call?.result?.result || role.call?.result?.rationale || role.job}</p>
      {role.call?.worker && <button type="button" onClick={() => nav.toThread(role.call!.worker!)}>Открыть чат агента</button>}
      </>}
    </div>
  </section>;
}

export function ComposerTeam() {
  const composer = useComposer();
  return composer.scope.kind === "thread" ? <TeamAtComposer key={composer.scope.threadId} threadId={composer.scope.threadId} /> : null;
}
