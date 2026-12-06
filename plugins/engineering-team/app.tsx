import { useEffect, useRef, useState } from "react";
import {
  definePluginApp, experimental_useRpcQuery as useQuery, experimental_useRpcMutation as useMutation, useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { api, type PermissionConflict, type Result } from "./contract.ts";
import { ComposerTeam, reviewTab } from "./composer-team.tsx";
import { ComposerSendButton, ComposerSendChoice, sendMenuItem, sendPopupId } from "./composer-send.tsx";
import { isRunning } from "./progress.ts";
import { useWatchRun } from "./watch-run.ts";
import { newModelsTab, NewThreadModelsButton, RoleModelsEditor } from "./role-models.tsx";
import { PermissionNotice } from "./permission-notice.tsx";
import "./app.css";

const statuses: Record<string, string> = {
  queued: "В очереди", running: "Работает", succeeded: "Завершён",
  failed: "Ошибка", cancelled: "Остановлен", canceled: "Остановлен",
  accepted: "Принято", needs_changes: "Нужны исправления", blocked: "Приёмка не подтверждена",
  passed: "Пройдена", not_run: "Не выполнена",
};
const statusOf = (value: string) => statuses[value] ?? value;
const labels: Record<string, string> = {
  decision: "Решение", assignment: "Поручение программисту", rationale: "Основание", result: "Что сделано",
  criteria: "Критерии приёмки", scope: "Границы", baseline: "Исходное состояние", files: "Файлы",
  checks: "Проверки", findings: "Замечания", blocker: "Препятствие",
};

function Evidence({ record }: { record: Result }) {
  return <dl className="et-report">
    {Object.entries(labels).flatMap(([key, label]) => {
      const value = record[key as keyof Result];
      if (!value?.length) return [];
      const List = key === "criteria" ? "ol" : "ul";
      return [<div key={key}>
        <dt>{label}</dt>
        <dd>{typeof value === "string" ? value : <List>{value.map((line, i) => <li key={i}>{typeof line === "string"
          ? line : <><strong>{line.status === "failed" ? "Не пройдена" : statusOf(line.status)}</strong>
            {line.criterion ? ` · Критерий ${line.criterion}` : ""}
            {" · "}{line.check}{line.evidence && " · " + line.evidence}</>}</li>)}</List>}</dd>
      </div>];
    })}
  </dl>;
}

function RunDetail({ threadId, runId, onFinished }: { threadId: string; runId: string; onFinished(): void }) {
  const nav = useBbNavigate();
  const { data, error, refetch } = useQuery({ contract: api, method: "detail", input: { threadId, runId } });
  const { mutate: stop, isPending } = useMutation({ contract: api, method: "stop" });
  const [feedback, notify] = useState("");
  const active = !!data && isRunning(data.run.status);
  useWatchRun(runId, active, refetch);
  const finished = useRef(false);
  useEffect(() => {
    if (data && !active && !finished.current) {
      finished.current = true;
      onFinished();
    }
  }, [data, active, onFinished]);

  if (error) return <p role="alert" className="et-note">История запуска недоступна. <button
    onClick={() => void refetch().catch(() => {})}>Повторить</button></p>;
  if (!data) return <p role="status" className="et-note">Загружаем этапы…</p>;
  return <section className="et-run" aria-label="Делегирование и приёмка">
    <div className="et-run-head">
      <div><strong>{data.result?.verdict ? statusOf(data.result.verdict) : statusOf(data.run.status)}</strong>
        {active && data.run.phase && <span className="et-muted"> · {data.run.phase}</span>}
      </div>
      {active && <button disabled={isPending} onClick={() => {
        void stop({ threadId, runId }).then(({ stopped }) => {
          if (!stopped) notify("Запуск уже завершён.");
          return refetch();
        }).catch(() => notify("Не удалось остановить запуск."));
      }}>Остановить</button>}
    </div>
    {feedback && <p role="status" className="et-note">{feedback}</p>}
    {data.run.status === "failed" && data.run.error && <p role="alert" className="et-note">{data.run.error}</p>}
    <details className="et-task"><summary>Исходное поручение</summary><p>{data.task}</p></details>
    <ol className="et-steps">
      {!data.calls.some(call => call.phase === "Оркестрация") && <li className="et-step"><span className="et-marker" data-status="succeeded" aria-hidden="true" /><div>
        <strong>Оркестратор</strong>
        <p className="et-muted">{data.mode === "audit" ? "Ставит задачу архитектору, затем передаёт критерии независимому аудитору."
          : "Ставит задачу архитектору, передаёт план программисту и результат независимому аудитору."}</p>
      </div></li>}
      {data.calls.map((call) => <li key={call.index} className="et-step">
        <span className="et-marker" data-status={call.status} aria-hidden="true" />
        <details>
          <summary><span><strong>{call.label}</strong><small>{call.phase ?? ""}{call.model ? " · " + call.model : ""}</small></span>
            <span className="et-muted">{statusOf(call.status)}</span></summary>
          {call.worker && <button className="et-link" onClick={() => nav.toThread(call.worker!)}>Открыть чат агента</button>}
          {call.result && <Evidence record={call.result} />}
        </details>
      </li>)}
    </ol>
    {data.result && <section className="et-verdict" aria-label="Итог приёмки">
      <strong>{data.result.verdict && statusOf(data.result.verdict)}</strong>
      <Evidence record={data.result} />
    </section>}
  </section>;
}

function Team({ threadId, environment }: { threadId: string; environment: { id: string } | null }) {
  const { data, error, refetch } = useQuery({ contract: api, method: "list", input: { threadId }, enabled: !!environment });
  const { mutate, isPending } = useMutation({ contract: api, method: "start" });
  const [task, setTask] = useState("");
  const [mode, setMode] = useState<"implement" | "audit">("implement");
  const [selected, select] = useState<string | null>(null);
  const [feedback, notify] = useState("");
  const [conflict, setConflict] = useState<PermissionConflict | null>(null);
  const starting = useRef(false);
  const runId = selected ?? data?.[0]?.id ?? null;

  async function start(useChatModel = false) {
    if (!task.trim() || starting.current) return;
    starting.current = true;
    notify("");
    try {
      const result = await mutate({ threadId, task, mode, useChatModel });
      if ("conflict" in result) {
        setConflict(result);
        return;
      }
      setConflict(null);
      select(result.runId);
      if (result.reused) notify("В этом чате уже выполняется запуск команды. Открыли его.");
    } catch (error) {
      setConflict(null);
      notify(error instanceof Error ? error.message : "Не удалось запустить команду.");
    }
    finally { starting.current = false; }
  }
  return <div className="et-panel">
    {!environment ? <p className="et-note">Для команды нужен чат с рабочей папкой.</p> : <>
      <details className="et-model-details"><summary>Модели команды</summary><RoleModelsEditor environmentId={environment.id} /></details>
      <form className="et-launch" onSubmit={(event) => { event.preventDefault(); void start(); }}>
        <label>Поручение команде
          <textarea rows={2} maxLength={6000} value={task} onChange={(event) => setTask(event.target.value)}
            placeholder="Ожидаемый результат и критерии приёмки" readOnly={isPending} />
        </label>
        <div className="et-actions">
          <select aria-label="Режим работы" value={mode} onChange={(event) => {
            setMode(event.target.value === "audit" ? "audit" : "implement");
            setConflict(null);
            notify("");
          }}>
            <option value="implement">Разработка и приёмка</option><option value="audit">Аудит без правок</option>
          </select>
          <button type="submit" disabled={!task.trim() || isPending}>
            {isPending ? "Запускаем…" : "Запустить команду"}
          </button>
        </div>
      </form>
      {conflict && <PermissionNotice conflict={conflict} disabled={!task.trim() || isPending} onFallback={() => void start(true)} />}
      {feedback && <p role="status" className="et-note">{feedback}</p>}
      {error && <p role="alert" className="et-note">История недоступна. <button onClick={() => void refetch().catch(() => {})}>Повторить</button></p>}
      {!!data?.length && <div className="et-history"><label>Запуск
        <select value={runId ?? ""} onChange={(event) => select(event.target.value)}>
          {runId && !data.some(({ id }) => id === runId) && <option value={runId}>Последний запуск</option>}
          {data.map((run) => <option value={run.id} key={run.id}>{new Date(run.createdAt).toLocaleString("ru-RU")} · {statusOf(run.status)}</option>)}
        </select>
      </label></div>}
      {runId && <RunDetail key={runId} threadId={threadId} runId={runId} onFinished={() => void refetch().catch(() => {})} />}
    </>}
  </div>;
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "team-composer", scopes: ["thread"],
    actions: [{ id: "send-route", component: ComposerSendButton }],
    experimental_popups: [{ id: sendPopupId, label: "Куда отправить", component: ComposerSendChoice }],
    sendMenu: [sendMenuItem],
    banners: [{ id: "engineering-team", chrome: "bare", component: ComposerTeam }],
  });
  app.composer.customize({ id: "team-models", scopes: ["new-thread"],
    banners: [{ id: "engineering-team-models", chrome: "bare", component: NewThreadModelsButton }] });
  app.slots.experimental_newThreadPanelAction({ id: newModelsTab.id, title: "Модели команды", icon: "Settings", layout: "flush",
    component: () => <div className="et-panel"><RoleModelsEditor /></div> });
  app.slots.settingsSection({ id: "role-models", title: "Модели команды", component: RoleModelsEditor });
  app.slots.experimental_tab({ ...reviewTab, title: "Инженерная команда", icon: "Workflow", layout: "flush",
    component: (props) => <Team key={props.threadId} {...props} />,
  });
});
