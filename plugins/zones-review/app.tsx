import { useState } from "react";
import { definePluginApp, experimental_Icon as Icon, experimental_useRpcMutation as useMutation,
  experimental_useRpcQuery as useQuery, Markdown, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { api, type Audit, type FileResult } from "./contract.ts";
import "./app.css";

const labels = { inside: "В рамках", outside: "За границей", uncertain: "Неясно" };
const timestamp = new Intl.DateTimeFormat("ru", { dateStyle: "short", timeStyle: "short" });
const basename = (path: string) => path.split(/[/\\]/).at(-1)!;

function FileAudit({ file }: { file: FileResult }) {
  const authors = [...new Set(file.history.commits.map(({ author }) => author))];
  return (
    <details className="zones-file">
      <summary>
        <span className="zones-file-label">
          <code title={file.path}>{basename(file.path)}</code>
          {file.owner && <small title={file.owner}>По правилам · {file.owner}</small>}
          {authors.length > 0 && <small title={authors.join(", ")}>Git · {authors.join(", ")}</small>}
        </span>
        <span className="zones-verdict" data-state={file.verdict}>{labels[file.verdict]}</span>
      </summary>
      <div className="zones-file-detail">
        <p className="zones-path">{file.path}</p>
        {file.rule && <blockquote>{file.rule}</blockquote>}
        <p>{file.reason}</p>
        {file.history.commits.length > 0
          ? <ul aria-label="Недавние коммиты файла">{file.history.commits.map((commit) => (
              <li key={commit.sha}><code>{commit.sha.slice(0, 8)}</code> {commit.author} · {commit.subject}</li>
            ))}</ul>
          : <p className="zones-muted">{file.history.status === "empty" ? "В доступной истории файла нет коммитов." : "Git-история недоступна."}</p>}
      </div>
    </details>
  );
}

function Report({ data }: { data: Audit }) {
  const groups = new Map<string, FileResult[]>();
  const order = { outside: 0, uncertain: 1, inside: 2 };
  for (const file of data.files.slice().sort((a, b) => order[a.verdict] - order[b.verdict])) {
    const key = file.zone ?? "Зона не определена";
    const group = groups.get(key) ?? [];
    group.push(file);
    groups.set(key, group);
  }
  const outside = data.files.filter(({ verdict }) => verdict === "outside").length;
  const uncertain = data.files.filter(({ verdict }) => verdict === "uncertain").length;
  return (
    <>
      <div className="zones-summary">
        {data.agent && <span>Агент сессии · {data.agent}</span>}
        <span>Файлы · {data.files.length}</span>
        {data.scope === "session" && <span>Вся беседа</span>}
        {outside > 0 && <span data-state="outside">За границей · {outside}</span>}
        {uncertain > 0 && <span data-state="uncertain">Неясно · {uncertain}</span>}
      </div>
      {data.phase === "queued" && <p className="zones-note" role="status">Проверка в очереди…</p>}
      {data.phase === "running" && <p className="zones-note" role="status">Проверяем правила и Git-историю…</p>}
      {data.phase === "failed" && <p className="zones-note" role="alert">Проверка не завершилась. Запустите её повторно.</p>}
      {data.phase === "partial" && <p className="zones-note">По части файлов модель не дала результат.</p>}
      {!data.configured && <p className="zones-note">Промпт зон не задан. Используются рамки задачи и доступная история.</p>}
      {data.partialInput && data.files.length > 0 && <p className="zones-note">Сведения о части правок неполные.</p>}
      {data.overview && <div className="zones-overview">
        <p className="zones-note">Записанных правок для проверки нет. Обзор основан на сообщениях беседы.</p>
        <Markdown content={data.overview} />
      </div>}
      {data.files.some(({ history }) => history.commits.length) && (
        <p className="zones-note">Имена из Git относятся к указанным коммитам. Авторство текущих правок по ним не определяется.</p>
      )}
      {[...groups].map(([zone, files]) => (
        <section className="zones-group" key={zone}>
          <h3>{zone} <small>{files.length}</small></h3>
          {files.map((file) => <FileAudit key={file.path} file={file} />)}
        </section>
      ))}
    </>
  );
}

function Panel({ threadId }: { threadId: string }) {
  const navigate = useBbNavigate();
  const { data, isLoading, error, refetch } = useQuery({ contract: api, method: "recent", input: { threadId } });
  const { mutate, isPending } = useMutation({ contract: api, method: "checkSession" });
  const [selected, select] = useState("");
  const [message, setMessage] = useState("");
  const current = data?.find(({ messageId }) => messageId === selected) ?? data?.[0];

  async function check() {
    setMessage("");
    try {
      const result = await mutate({ threadId });
      if (result.state === "running") setMessage("Проверка этой беседы уже запущена.");
      select("session-overview");
      await refetch();
    } catch {
      setMessage("Не удалось запустить проверку. Попробуйте ещё раз.");
    }
  }
  return (
    <div className="zones-panel">
      <header className="zones-toolbar">
        <button type="button" onClick={() => void check()} disabled={isPending}>
          {isPending ? "Запускаем…" : "Проверить всю беседу"}
        </button>
        <button type="button" title="Настроить зоны" aria-label="Настроить зоны" onClick={() => navigate.experimental_toSettings()}>
          <Icon name="Settings" aria-hidden="true" />
        </button>
      </header>
      <div className="zones-scroll">
        {isLoading && <p className="zones-note" role="status">Загружаем память проверок…</p>}
        {error && <p className="zones-note" role="alert">Не удалось открыть память проверок. <button onClick={() => void refetch()}>Повторить</button></p>}
        {message && <p className="zones-note" role="status">{message}</p>}
        {!isLoading && !error && !current && <p className="zones-note">Проверки появятся после завершённого хода с правками.</p>}
        {current && <>
          {data && data.length > 1 && (
            <label className="zones-select">Проверка
              <select value={current.messageId} onChange={(event) => select(event.target.value)}>
                {data.map((audit) => <option key={audit.messageId} value={audit.messageId}>{audit.scope === "session" ? "Вся беседа" : "Ход"} · {timestamp.format(audit.happenedAt)}</option>)}
              </select>
            </label>
          )}
          <Report data={current} />
        </>}
      </div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_tab({
    context: { kind: "thread" }, availability: "fixed", id: "zones",
    title: "Зоны ответственности", icon: "SecurityCheck", layout: "flush",
    component: ({ threadId }) => <Panel key={threadId} threadId={threadId} />,
  });
});
