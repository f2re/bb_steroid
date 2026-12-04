import { useEffect, useId, useRef, useState } from "react";
import {
  definePluginApp, experimental_Diff as Diff, experimental_Icon as Icon,
  experimental_ProviderModelPicker as ModelPicker, experimental_useRpcMutation as useMutation,
  experimental_useRpcQuery as useQuery, Markdown, ThreadChat,
} from "@get-bb/plugin-sdk/app";
import { api, type SessionIndex } from "./contract.ts";
import { quick, sameSettings, type Explanation, type ReviewSettings } from "./quick-contract.ts";
import "./app.css";

type Selection = Parameters<NonNullable<React.ComponentProps<typeof ModelPicker>["onChange"]>>[0];
type File = SessionIndex["files"][number];
type ReviewPhase = "waiting" | "ready" | "failed" | "stale";
type Popup = {
  anchor: HTMLButtonElement;
  path: string | null;
  pending: boolean;
  workerId?: string;
  job?: Explanation;
};
const defaultModel: Selection = { providerId: "codex", model: "gpt-6.2-sol", reasoningLevel: "low", serviceTier: "default" };
const statusLabels = { added: "Добавлен", deleted: "Удалён", modified: "Изменён" };
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const formatCount = new Intl.NumberFormat("ru", { maximumFractionDigits: 0 });

function FileDiff({ threadId, path }: { threadId: string; path: string }) {
  const { data, isLoading, error, refetch } = useQuery({ contract: api, method: "file", input: { threadId, path } });
  if (isLoading) return <p role="status" className="session-note">Загружаем изменения…</p>;
  if (error) return <p className="session-note">Сравнение недоступно. <button onClick={() => void refetch()}>Повторить</button></p>;
  if (!data?.changes.length) return <p className="session-note">Сравнение пока недоступно.</p>;
  return (
    <div className="session-diff">
      {data.changes.map((change, i) => (
        <section className="session-change" key={i} aria-label={`Правка ${i + 1}`}>
          {data.changes.length > 1 && <p className="session-note">Правка {i + 1} · {statusLabels[change.status]}</p>}
          {change.patch ? <Diff patch={change.patch} path={path} /> : <p className="session-note">Построчное сравнение недоступно.</p>}
        </section>
      ))}
    </div>
  );
}

function Spinner() {
  return <Icon name="LoaderCircle" className="session-spin" aria-hidden="true" />;
}

const labels = {
  waiting: "Разбор выполняется", ready: "Готовый разбор", failed: "Разбор не удался", stale: "Правки изменились",
};

function ReviewIndicator({ phase }: { phase?: ReviewPhase }) {
  if (phase === "waiting") return <Spinner />;
  if (phase === "ready") return <Icon name="CircleCheck" className="session-review-ready" aria-hidden="true" />;
  if (phase === "stale") return <Icon name="Clock" aria-hidden="true" />;
  if (phase === "failed") return <Icon name="CircleAlert" aria-hidden="true" />;
  return <Icon name="Sparkles" aria-hidden="true" />;
}

function ExplanationResult({ threadId, path, workerId, initial, retry, openChat, settings, refreshSettings }: {
  threadId: string; path: string | null; workerId: string; initial?: Explanation; retry(): void; openChat(id: string): void;
  settings: ReviewSettings; refreshSettings(): void;
}) {
  const { data, error, refetch } = useQuery({
    contract: quick, method: "explanation", input: { threadId, path, workerId }, enabled: !initial || initial.phase === "waiting",
  });
  const result = data ?? initial;
  if (error) {
    return <p role="alert" className="session-popover-status">Статус недоступен. <button onClick={() => void refetch().catch(() => {})}>Проверить</button></p>;
  }
  if (result?.phase === "failed") {
    return <p role="alert" className="session-popover-status">Ответ не получен. <button onClick={retry}>Повторить</button></p>;
  }
  if (!result || result.phase === "waiting") {
    return <p role="status" className="session-popover-status"><Spinner /> {result?.progress ? `Порции ${result.progress.completed} из ${result.progress.total}…` : "Загружаем разбор…"}</p>;
  }
  return (
    <>
      <div className="session-explanation-text" aria-live="polite"><Markdown content={result.markdown ?? ""} /></div>
      <footer className="session-popover-footer">
        <span>{result.model}</span>
        <div>
          {!sameSettings(result.settings, settings) && settings.model && <button type="button" onClick={refreshSettings}>С новыми настройками</button>}
          {result.chatId !== null && <button type="button" onClick={() => openChat(result.chatId ?? result.workerId)}>Продолжить в чате</button>}
        </div>
      </footer>
    </>
  );
}

function ExplanationPopup({ id, popup, threadId, close, retry, openChat, settings, refreshSettings }: {
  id: string; popup: Popup; threadId: string; close(): void; retry(): void; openChat(id: string): void;
  settings: ReviewSettings; refreshSettings(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  const anchor = popup.anchor;
  const workerId = popup.workerId ?? popup.job?.workerId;

  useEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    function position() {
      if (!panel?.matches(":popover-open")) return;
      const rect = anchor.getBoundingClientRect();
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      panel.style.left = `${Math.max(8, Math.min(rect.right - width, innerWidth - width - 8))}px`;
      const below = rect.bottom + 6;
      const above = rect.top - height - 6;
      panel.style.top = `${below + height < innerHeight - 8 ? below : Math.max(8, above)}px`;
    }
    function toggle() {
      if (!panel?.matches(":popover-open")) closeRef.current();
      else position();
    }
    panel.showPopover();
    position();
    panel.focus({ preventScroll: true });
    const resize = new ResizeObserver(position);
    resize.observe(panel);
    panel.addEventListener("toggle", toggle);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      resize.disconnect();
      panel.removeEventListener("toggle", toggle);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      if (panel.matches(":popover-open")) panel.hidePopover();
    };
  }, [anchor]);

  return (
    <div ref={ref} id={id} popover="auto" tabIndex={-1} className="session-explanation" role="region" aria-label={popup.path ? `Объяснение правок в ${nameOf(popup.path)}` : "Разбор всех правок"}>
      <header>
        {popup.path ? <code title={popup.path}>{nameOf(popup.path)}</code> : <strong>Разбор всех правок</strong>}
        <button type="button" className="session-icon-button" aria-label="Закрыть объяснение" onClick={() => { close(); anchor.focus(); }}>
          <Icon name="X" aria-hidden="true" />
        </button>
      </header>
      {popup.pending
        ? <p role="status" className="session-popover-status"><Spinner /> Собираем контекст…</p>
        : workerId
          ? <ExplanationResult key={workerId} threadId={threadId} path={popup.path} workerId={workerId} initial={popup.job} retry={retry} openChat={openChat}
            settings={settings} refreshSettings={refreshSettings} />
          : <p role="alert" className="session-popover-status">Не удалось запустить модель. <button onClick={retry}>Повторить</button></p>}
    </div>
  );
}

function Stats({ file }: { file: File }) {
  return file.added == null || file.deleted == null
    ? <span className="session-stats session-stats-missing" title="Сводное число строк недоступно" aria-label="Сводное число строк недоступно">—</span>
    : (
      <span className="session-stats" role="img" aria-label={`Добавлено ${file.added}, удалено ${file.deleted} строк`}>
        <span className="session-added">+{formatCount.format(file.added)}</span>
        <span className="session-deleted">−{formatCount.format(file.deleted)}</span>
      </span>
    );
}

function FileRow({ threadId, file, selected, explaining, phase, popupId, canExplain, onSelect, explain }: {
  threadId: string; file: File; selected: boolean; explaining: boolean; phase?: ReviewPhase; popupId: string;
  canExplain: boolean; onSelect(): void; explain(anchor: HTMLButtonElement): void;
}) {
  const cut = file.path.lastIndexOf("/");
  const directory = cut === -1 ? "" : file.path.slice(0, cut);
  return (
    <li className="session-file">
      <div className="session-file-row" data-expanded={selected}>
        <button type="button" className="session-file-toggle" title={file.path} onClick={onSelect} aria-expanded={selected}>
          <Icon name={selected ? "ChevronDown" : "ChevronRight"} className="session-chevron" aria-hidden="true" />
          <span className="session-file-path">
            <strong>{nameOf(file.path)}</strong>
            {directory && <small dir="ltr" aria-hidden="true">{directory}</small>}
          </span>
        </button>
        <Stats file={file} />
        <button type="button" className="session-icon-button session-explain-button" aria-expanded={explaining}
          aria-controls={explaining ? popupId : undefined} disabled={!canExplain}
          aria-label={`${nameOf(file.path)} · ${phase ? labels[phase] : "Объяснить изменения"}`}
          title={phase ? labels[phase] : "Объяснить изменения"}
          onClick={(event) => explain(event.currentTarget)}>
          <ReviewIndicator phase={phase} />
        </button>
      </div>
      {selected && <FileDiff threadId={threadId} path={file.path} />}
    </li>
  );
}

function SessionPanel({ threadId, environmentId }: { threadId: string; environmentId: string | null }) {
  const [path, setPath] = useState<string | null>(null);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [chatId, setChatId] = useState<string | null>(null);
  const [selection, select] = useState<Selection>(defaultModel);
  const [context, setContext] = useState("");
  const [showContext, toggleContext] = useState(false);
  const popupId = useId();
  const requestNumber = useRef(0);
  const { data, isLoading, error, refetch } = useQuery({ contract: api, method: "session", input: { threadId } });
  const { mutate: request } = useMutation({ contract: quick, method: "requestExplanation" });
  const starting = useRef(new Map<string | null, Promise<Explanation>>());
  const results = new Map(data?.explanations.map((result) => [result.path, result]));
  const { providerId, model, reasoningLevel, serviceTier } = selection;
  const settings = { providerId, model, reasoningLevel: reasoningLevel ?? null, serviceTier: serviceTier ?? null, context: context.trim() };

  function phaseFor(filePath: string | null) {
    return popup?.path === filePath && popup.pending ? "waiting" : results.get(filePath)?.phase;
  }
  const sessionPhase = phaseFor(null);
  const canAsk = (phase?: ReviewPhase) => Boolean(selection.model && environmentId) || phase === "ready" || phase === "waiting";

  function close() {
    requestNumber.current++;
    setPopup(null);
  }

  function ask(filePath: string | null, anchor: HTMLButtonElement, action: "open" | "retry" | "settings" = "open") {
    const id = ++requestNumber.current;
    const result = results.get(filePath);
    if (action === "open" && (result?.phase === "ready" || result?.phase === "waiting") && !starting.current.has(filePath)) {
      setPopup({ path: filePath, anchor, pending: false, workerId: result.workerId });
      return;
    }
    setPopup({ path: filePath, anchor, pending: true });
    let work = starting.current.get(filePath);
    if (!work) {
      work = request({ threadId, path: filePath, ...settings, useNewSettings: action === "settings" })
        .finally(() => starting.current.delete(filePath));
      starting.current.set(filePath, work);
    }
    void work.then((job) => {
      if (requestNumber.current === id) setPopup({ path: filePath, anchor, pending: false, job });
    }).catch(() => {
      if (requestNumber.current === id) setPopup({ path: filePath, anchor, pending: false });
    });
  }

  if (chatId) return (
    <div className="session-panel">
      <header className="session-toolbar"><button type="button" onClick={() => setChatId(null)}>← К файлам</button></header>
      <div className="session-embedded"><ThreadChat key={chatId} threadId={chatId} variant="compact" /></div>
    </div>
  );

  return (
    <div className="session-panel">
      <header className="session-toolbar">
        <div className="session-toolbar-review">
          <span className="session-title">Правки {data?.files.length ? <span>{data.files.length}</span> : null}</span>
          <button type="button" className="session-review-all"
            disabled={!data?.files.length || !canAsk(sessionPhase)}
            title={sessionPhase ? labels[sessionPhase] : undefined}
            aria-label={sessionPhase ? `Разобрать все · ${labels[sessionPhase]}` : undefined}
            aria-expanded={popup?.path === null} aria-controls={popup?.path === null ? popupId : undefined}
            onClick={({ currentTarget }) => popup?.path === null ? close() : ask(null, currentTarget)}>
            <ReviewIndicator phase={sessionPhase} />
            Разобрать все
          </button>
        </div>
        <div className="session-tools" role="group" aria-label="Настройки объяснения">
          <ModelPicker value={selection} onChange={select} align="end"
            routing={environmentId ? { kind: "environment", environmentId } : undefined} />
          <button type="button" title="Дополнительный контекст" aria-label="Дополнительный контекст"
            className="session-icon-button" aria-expanded={showContext} onClick={() => toggleContext(!showContext)}>
            <Icon name="SlidersHorizontal" aria-hidden="true" />
          </button>
          <button type="button" title="Обновить список" aria-label="Обновить список" className="session-icon-button"
            onClick={() => void refetch().catch(() => {})}>
            <Icon name="RefreshCw" aria-hidden="true" />
          </button>
        </div>
      </header>
      {showContext && (
        <div className="session-context">
          <label>
            Дополнительный контекст
            <textarea rows={2} value={context} maxLength={4000} onChange={(event) => setContext(event.target.value)}
              placeholder="Что важно учесть или где заканчивается задача" />
          </label>
          <p>Модель также получит запрос задачи, ответ агента и связанные правки.</p>
          {data?.review && <button type="button" onClick={() => setChatId(data.review!.id)}>Предыдущий чат</button>}
        </div>
      )}
      <div className="session-scroll">
        {data?.partial && <p className="session-note">Часть правок восстановлена по журналу BB.</p>}
        {isLoading && <p role="status" className="session-note">Собираем файлы…</p>}
        {error && <p role="alert" className="session-note">Не удалось получить список. <button onClick={() => void refetch()}>Повторить</button></p>}
        {!isLoading && !error && !data?.files.length && (
          <p className="session-note">{data?.active
            ? "Агент работает. Сохранённые правки появятся после завершения хода."
            : "В журнале BB и снимках рабочей папки нет сохранённых правок."}</p>
        )}
        <ul className="session-files">
          {data?.files.map((file) => (
            <FileRow key={file.path} threadId={threadId} file={file} selected={path === file.path}
              explaining={popup?.path === file.path} phase={phaseFor(file.path)}
              canExplain={canAsk(phaseFor(file.path))} popupId={popupId}
              onSelect={() => setPath(path === file.path ? null : file.path)}
              explain={(anchor) => popup?.path === file.path ? close() : ask(file.path, anchor)} />
          ))}
        </ul>
      </div>
      {popup && <ExplanationPopup key={popup.path} id={popupId} popup={popup} close={close} threadId={threadId}
        retry={() => ask(popup.path, popup.anchor, "retry")}
        openChat={(id) => { close(); setChatId(id); }}
        settings={settings} refreshSettings={() => ask(popup.path, popup.anchor, "settings")} />}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_tab({
    context: { kind: "thread" }, availability: "fixed", id: "files", title: "Файлы сессии", icon: "EditFile", layout: "flush",
    component: ({ threadId, environment }) => (
      <SessionPanel key={threadId} threadId={threadId} environmentId={environment?.id ?? null} />
    ),
  });
});
