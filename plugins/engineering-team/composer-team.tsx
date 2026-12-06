import { useEffect, useId, useRef, useState } from "react";
import {
  experimental_Icon as Icon, experimental_useAppPanel as usePanel, experimental_useRpcQuery as useQuery,
  useBbNavigate, useComposer,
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
  const disclosureId = useId();
  const [selected, select] = useState<Role | null>(null);
  const disclosure = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const history = useQuery({ contract: api, method: "list", input: { threadId } });
  const latest = history.data?.[0];
  const run = useQuery({ contract: api, method: "detail", input: { threadId, runId: latest?.id ?? "none" }, enabled: !!latest });
  const detail = run.data?.run.id === latest?.id ? run.data : undefined;
  const progress = teamProgress(detail);
  const awaiting = !!latest && !detail;
  const active = progress.running || (awaiting && isRunning(latest?.status));
  useWatchRun(latest?.id ?? null, active, run.refetch);
  const role = progress.roleSteps.find(({ id }) => id === selected);
  const error = !!(run.error || history.error);
  const caption = error ? "Не удалось обновить состояние команды."
    : awaiting ? "Загружаю состояние команды…" : progress.caption;
  const speaker = awaiting || error ? "orchestrator" : progress.speaker;
  const compactCaption = active && !awaiting && !error ? progress.compactCaption : caption;
  const verdict = active || awaiting || error ? undefined : detail?.result?.verdict;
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
  if (!latest && !error) return null;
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
      <span className="et-speech" data-role={speaker} data-pending={active} data-fault={error}
        data-returning={progress.returning} data-verdict={verdict}
        role="status" title={caption}>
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
