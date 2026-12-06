import { useId, useRef, useState } from "react";
import {
  experimental_Icon as Icon, experimental_useAppPanel as usePanel, experimental_useRpcQuery as useQuery,
  experimental_useRpcMutation as useMutation, useBbNavigate, useComposer,
} from "@get-bb/plugin-sdk/app";
import { api } from "./contract.ts";
import { isRunning, roleStateText, teamProgress, type Role } from "./progress.ts";
import { useWatchRun } from "./watch-run.ts";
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
  const sending = useRef(false);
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
  const attempt = async () => {
    if (disabled || sending.current) return;
    sending.current = true;
    notify("");
    setFault(false);
    const draft = composer.draft;
    try {
      const result = await mutate({ threadId, task, mode: "implement" });
      setStarted({ id: result.runId, status: result.status });
      select(null);
      if (!result.reused) {
        // A slow launch must not clear newly typed text or newly added attachments.
        try { composer.replace((current) => current === draft ? { text: "", mentions: [] } : current); }
        catch { /* The workflow was started; the editor can have been unmounted. */ }
      }
    } catch {
      setFault(true);
      notify("Не удалось передать задачу. Текст остался в поле ввода.");
    } finally { sending.current = false; }
  };
  return <section className="et-composer-team" aria-label="Разработка и приёмка" onKeyDown={(event) => {
    if (event.key !== "Escape" || !selected) return;
    event.stopPropagation();
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-role="${selected}"].et-character`)?.focus();
    select(null);
  }}>
    <div className="et-team-bar">
      <div className="et-team-flow" role="group" aria-label="Роли и передача задачи">
        {progress.roleSteps.map((step, index) => <div className="et-flow-step" key={step.id}>
          {index > 0 && <span className="et-handoff"
            data-active={active && (progress.returning ? step.id === "auditor" : progress.hop === step.id)}
            aria-hidden="true"><Icon name={progress.returning && step.id === "auditor" ? "ChevronLeft" : "ChevronRight"} /></span>}
          <button type="button" className="et-character" data-role={step.id} data-state={step.state}
            aria-expanded={selected === step.id} aria-controls={selected === step.id ? disclosureId : undefined}
            aria-label={`${step.label}. ${roleStateText[step.state]}`}
            title={`${step.label} · ${roleStateText[step.state]}`} onClick={() => select(selected === step.id ? null : step.id)}>
            <span className="et-avatar"><Icon name={step.icon} aria-hidden="true" />
              {step.state !== "idle" && step.state !== "skipped" && <span className="et-avatar-state" aria-hidden="true">
                <Icon name={step.state === "done" ? "Check" : step.state === "failed" ? "X" : step.state === "stopped" ? "Minus" : "CircleDot"} />
              </span>}
            </span>
            <span className="et-character-name">{step.label}</span>
          </button>
        </div>)}
      </div>
      <div className="et-team-controls">
        <button type="button" className="et-team-launch" disabled={disabled} aria-describedby={noteId}
          onClick={() => void attempt()}>
          <Icon name="Workflow" aria-hidden="true" /><span>{isPending ? "Передаём…" : active ? "Команда работает" : "Разработка и приёмка"}</span>
        </button>
        <button type="button" className="et-team-inspect" title="Открыть детали команды" aria-label="Открыть детали команды"
          onClick={() => panel.openTab({ tab: reviewTab })}><Icon name="PanelRight" aria-hidden="true" /></button>
      </div>
    </div>
    <div className="et-caption-row">
      <span className="et-speech" data-role={speaker} data-pending={active || isPending} data-fault={fault || !!run.error || !!history.error} id={noteId} role="status">
        {active && speaker !== "orchestrator"
          ? <span className="et-speech-emoji" aria-hidden="true">{speechEmoji[speaker]}</span>
          : <Icon name={progress.returning ? "Undo2" : "MessageCircle"} aria-hidden="true" />}
        {caption}
      </span>
      {(run.error || history.error) && <button type="button" className="et-team-retry"
        onClick={() => { void history.refetch().catch(() => {}); if (latest) void run.refetch().catch(() => {}); }}>Повторить</button>}
    </div>
    {role && <div id={disclosureId} className="et-role-disclosure">
      <strong>{role.label}</strong> <span>{roleStateText[role.state]}</span>
      {role.call?.model && <span>{role.call.model}</span>}
      <p>{role.call?.result?.decision || role.call?.result?.result || role.call?.result?.rationale || role.job}</p>
      {role.call?.worker && <button type="button" onClick={() => nav.toThread(role.call!.worker!)}>Открыть чат агента</button>}
    </div>}
  </section>;
}

export function ComposerTeam() {
  const composer = useComposer();
  return composer.scope.kind === "thread" ? <TeamAtComposer key={composer.scope.threadId} threadId={composer.scope.threadId} /> : null;
}
