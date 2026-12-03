import { useEffect, useState, type FormEvent } from "react";
import {
  definePluginApp, experimental_Diff as Diff, experimental_ProviderModelPicker as ModelPicker,
  experimental_useRpcMutation as useMutation, experimental_useRpcQuery as useQuery, ThreadChat,
} from "@get-bb/plugin-sdk/app";
import { api, type Change, type Review } from "./contract.ts";
import "./app.css";

type Selection = Parameters<NonNullable<React.ComponentProps<typeof ModelPicker>["onChange"]>>[0];
const defaultModel: Selection = { providerId: "codex", model: "gpt-6.2-sol", reasoningLevel: "low", serviceTier: "default" };
const statusLabels = { added: "Добавлен", deleted: "Удалён", modified: "Изменён" };
const defaultQuestion = "Кратко объясни, что здесь изменилось и почему выбран такой подход.";

function FileDiff({ threadId, path, onExplain }: { threadId: string; path: string; onExplain(): void }) {
  const { data, isLoading, error, refetch } = useQuery({ contract: api, method: "file", input: { threadId, path } });
  if (isLoading) return <p role="status" className="session-note">Загружаем изменения…</p>;
  if (error) return <p className="session-note">Сравнение недоступно. <button onClick={() => void refetch()}>Повторить</button></p>;
  if (!data?.changes.length) return <p className="session-note">Сравнение пока недоступно.</p>;
  const changes = data.changes;
  return (
    <div className="session-diff">
      <div className="session-diff-tools">
        <span>{changes.length > 1 ? "От ранних правок к поздним" : "Сохранённые изменения"}</span>
        <button type="button" className="session-control" onClick={onExplain}>Объяснить</button>
      </div>
      {changes.map((change, i) => (
        <section className="session-change" key={i} aria-label={`Правка ${i + 1}`}>
          {changes.length > 1 && <p className="session-note">Правка {i + 1} · {statusLabels[change.status]}</p>}
          {change.patch ? <Diff patch={change.patch} path={path} /> : <p className="session-note">Построчное сравнение недоступно.</p>}
        </section>
      ))}
    </div>
  );
}

function ExplainForm({ threadId, environmentId, path, onStarted }: {
  threadId: string; environmentId: string | null; path: string; onStarted(review: Review): void;
}) {
  const [selection, select] = useState<Selection>(defaultModel);
  const [question, setQuestion] = useState(defaultQuestion);
  const [context, setContext] = useState("");
  const [includeTask, setIncludeTask] = useState(false);
  const { mutate, error, isPending } = useMutation({ contract: api, method: "start" });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!question.trim() || !selection.model || !environmentId) return;
    try {
      const review = await mutate({
        threadId, path, question, context, includeTask,
        providerId: selection.providerId, model: selection.model,
        reasoningLevel: selection.reasoningLevel ?? null, serviceTier: selection.serviceTier ?? null,
      });
      onStarted(review);
    } catch { /* RPC error remains on the form. */ }
  }

  return (
    <form className="session-form" onSubmit={(event) => void submit(event)}>
      <div className="session-form-source">
        <span>Модель увидит сохранённые правки файла</span>
        <code>{path}</code>
      </div>
      <label className="session-field">
        <span>Вопрос</span>
        <textarea rows={3} value={question} maxLength={1600} onChange={(event) => setQuestion(event.target.value)} />
      </label>
      <label className="session-check">
        <input type="checkbox" checked={includeTask} onChange={(event) => setIncludeTask(event.target.checked)} />
        Добавить последний запрос и ответ
      </label>
      <label className="session-field">
        <span>Дополнительный контекст</span>
        <textarea rows={2} value={context} maxLength={4000} onChange={(event) => setContext(event.target.value)}
          placeholder="Что важно учесть в ответе" />
      </label>
      <div className="session-form-actions">
        <div role="group" aria-label="Выбор модели">
          <ModelPicker value={selection} onChange={select} disabled={isPending}
            routing={environmentId ? { kind: "environment", environmentId } : undefined} />
        </div>
        <button type="submit" className="session-control session-primary"
          disabled={isPending || !question.trim() || !selection.model || !environmentId}>
          {isPending ? "Открываем чат…" : "Спросить"}
        </button>
      </div>
      {error && <p role="alert" className="session-error">Не удалось начать разбор. Проверьте доступность модели и повторите запрос.</p>}
    </form>
  );
}

function shortName(path: string) {
  const cut = path.lastIndexOf("/");
  return { name: path.slice(cut + 1), directory: cut === -1 ? "" : path.slice(0, cut) };
}

function FileRow({ threadId, item, selected, onSelect, onExplain }: {
  threadId: string; item: Pick<Change, "path" | "status"> & { count: number };
  selected: boolean; onSelect(): void; onExplain(): void;
}) {
  const { name, directory } = shortName(item.path);
  return (
    <li className="session-file">
      <button type="button" className="session-file-toggle" onClick={onSelect} aria-expanded={selected} title={item.path}>
        <span className="session-file-path">
          <strong>{name}</strong>
          {directory && <small>{directory}</small>}
        </span>
        <span className="session-file-stat" data-status={item.status}>
          {statusLabels[item.status]}{item.count > 1 ? ` · ${item.count}` : ""}
        </span>
      </button>
      {selected && <FileDiff threadId={threadId} path={item.path} onExplain={onExplain} />}
    </li>
  );
}

function SessionPanel({ threadId, environmentId }: { threadId: string; environmentId: string | null }) {
  const [active, setActive] = useState<"files" | "chat">("files");
  const [path, setPath] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const { data, isLoading, error, refetch } = useQuery({ contract: api, method: "session", input: { threadId } });
  const chat = review ?? data?.review;

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refetch().catch(() => {});
    }, 8_000);
    return () => window.clearInterval(timer);
  }, [refetch]);

  function ask(filePath: string) {
    setPath(filePath);
    setDraft(filePath);
    setActive("chat");
  }

  return (
    <div className="session-panel">
      <nav className="session-nav" aria-label="Режим вкладки">
        <button type="button" aria-pressed={active === "files"} onClick={() => setActive("files")}>
          Правки {data?.files.length ? <span>{data.files.length}</span> : null}
        </button>
        <button type="button" aria-pressed={active === "chat"} onClick={() => setActive("chat")}>Объяснения</button>
        {active === "files" && <button type="button" className="session-refresh" onClick={() => void refetch()}>Обновить</button>}
      </nav>
      {active === "files" && (
        <div className="session-scroll">
          {data?.partial && <p className="session-note">Часть правок восстановлена по журналу BB. Список может быть неполным.</p>}
          {isLoading && <p role="status" className="session-note">Собираем файлы…</p>}
          {error && <p role="alert" className="session-note">Не удалось получить список. Нажмите «Обновить».</p>}
          {!isLoading && !error && !data?.files.length && (
            <p className="session-note">{data?.active
              ? "Агент работает. Сохранённые правки появятся после завершения хода."
              : "В журнале BB и снимках рабочей папки нет сохранённых правок."}</p>
          )}
          <ul className="session-files">
            {data?.files.map((item) => <FileRow key={item.path} threadId={threadId} item={item} selected={path === item.path}
              onSelect={() => setPath(path === item.path ? null : item.path)} onExplain={() => ask(item.path)} />)}
          </ul>
        </div>
      )}
      {active === "chat" && draft && (
        <div className="session-scroll">
          {chat && <button type="button" className="session-back" onClick={() => setDraft(null)}>Вернуться к разбору</button>}
          <ExplainForm key={draft} threadId={threadId} environmentId={environmentId} path={draft}
            onStarted={(next) => { setReview(next); setDraft(null); }} />
        </div>
      )}
      {active === "chat" && !draft && chat && (
        <div className="session-chat">
          <div className="session-chat-source">
            <code title={chat.path}>{chat.path}</code>
            <span>{chat.model}{chat.includeTask ? " · с запросом и ответом" : ""}{chat.hasContext ? " · с контекстом" : ""}</span>
            <button type="button" className="session-control" onClick={() => ask(chat.path)}>Новый разбор</button>
          </div>
          <div className="session-embedded">
            <ThreadChat key={chat.id} threadId={chat.id} variant="compact" />
          </div>
        </div>
      )}
      {active === "chat" && !draft && !chat && (
        <p className="session-note">{path ? <button onClick={() => ask(path)}>Запросить объяснение</button>
          : "Откройте файл на вкладке «Правки» и нажмите «Объяснить»."}</p>
      )}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "fixed",
    id: "files",
    title: "Файлы сессии",
    icon: "Files",
    layout: "flush",
    component: ({ threadId, environment }) => (
      <SessionPanel key={threadId} threadId={threadId} environmentId={environment?.id ?? null} />
    ),
  });
});
