import { useEffect, useRef, useState } from "react";
import {
  experimental_Icon as Icon, experimental_useAppPanel as useAppPanel,
  experimental_useFixedTabTarget as useFixedTabTarget, experimental_useRpcMutation as useMutation,
  experimental_useRpcQuery as useQuery, useBbNavigate, type ExperimentalThreadHeaderRowProps,
} from "@get-bb/plugin-sdk/app";
import { api, target, targetKey, type SavedItem, type Target } from "./contract.ts";
import { orderedWork, refOf, stateLabels, threadStatus, workTone } from "./work-items.ts";
import "./thread-work.css";

export const workTab = {
  id: "thread-work",
  availability: "fixed",
  context: { kind: "thread" },
  experimental_target: {
    validate: (value: unknown): value is Target => target.safeParse(value).success,
  },
} as const;

const panelPath = "activity";
const semanticallySame = (a: Target | null | undefined, b: Target) => Boolean(a && targetKey(a) === targetKey(b));
const stateOf = (item: SavedItem) => stateLabels[item.state] ?? item.state;
const labelOf = (item: SavedItem) => `${item.project}${refOf(item)} · ${stateOf(item)} · ${item.title}`;
const perStrip = 9;
const isWorking = (status: string) => status === "active" || status === "starting";

function useWork(threadId: string) {
  const feed = useQuery({ contract: api, method: "feed", input: {} });
  const links = useQuery({ contract: api, method: "threadLinks", input: { threadId } });
  const rows = feed.data?.entries ?? [];
  const saved = links.data ?? [];
  const current = orderedWork(rows, saved);
  return { feed, links, rows, saved, current };
}

function Signal({ item }: { item: SavedItem & { pending?: boolean } }) {
  return <span className="gw-signal" data-tone={workTone(item)}>
    <Icon name={item.kind === "mr" ? "GitPullRequest" : item.kind === "task" ? "ListTodo" : "CircleDot"} aria-hidden="true" />
  </span>;
}

export function WorkStrip({ threadId }: ExperimentalThreadHeaderRowProps) {
  const { feed, current, saved } = useWork(threadId);
  const panel = useAppPanel();
  const nav = useBbNavigate();
  if (!feed.data?.host) return null;
  function open(item?: Target) {
    const payload = item && { projectId: item.projectId, iid: item.iid, kind: item.kind };
    const opened = panel.openTab({ tab: workTab, target: payload });
    if (!opened) nav.toPluginPanel(panelPath, payload ? { subPath: [payload.projectId, payload.kind, payload.iid].join(":") } : undefined);
  }
  return <nav className="gw-strip gw-theme" aria-label="Активная работа в GitLab">
    <button type="button" className="gw-strip-launch" onClick={() => open()} title="Открыть рабочую панель GitLab">
      <Icon name="GitMerge" aria-hidden="true" /><span>GitLab</span>
    </button>
    <div className="gw-dots">
      {current.slice(0, perStrip).map((item) => (
        <button className="gw-dot" type="button" key={targetKey(item)}
          title={labelOf(item)} aria-label={labelOf(item)}
          data-linked={saved.some((entry) => semanticallySame(entry, item))}
          onClick={() => open(item)}><Signal item={item} /></button>
      ))}
    </div>
    {current.length > perStrip && (
      <button type="button" className="gw-overflow" title="Показать всю активную работу" onClick={() => open()}>
        +{current.length - perStrip}
      </button>
    )}
    {!current.length && <span className="gw-muted">{saved.length ? "Есть привязки" :
      feed.data.state === "error" ? "Нет связи с GitLab" : "Нет активных карточек"}</span>}
  </nav>;
}

export function LinkedChats({ item, currentId }: { item: Target; currentId?: string }) {
  const nav = useBbNavigate();
  const { data, error, isLoading, refetch } = useQuery({ contract: api, method: "linkedChats", input: {
    projectId: item.projectId, iid: item.iid, kind: item.kind,
  } });
  if (error) return <p className="ga-meta gw-muted">Связанные чаты недоступны. <button type="button" className="gw-text"
    onClick={() => void refetch().catch(() => {})}>Повторить</button></p>;
  if (isLoading) return <p className="ga-meta gw-muted" role="status">Загружаем связанные чаты…</p>;
  if (!data?.length) return currentId ? <p className="gw-muted">Связанных чатов пока нет.</p> : null;
  const live = data.filter(({ archived, status }) => !archived && isWorking(status));
  const idle = data.filter((chat) => !live.includes(chat));
  return <section className="gw-linked" aria-label="Связанные чаты BB">
    <h3>Чаты BB</h3>
    <ul>
      {[...live, ...idle].map((chat) => <li key={chat.id}>
        <Icon name={isWorking(chat.status) ? "Activity" : "MessageSquare"} aria-hidden="true" />
        {chat.id === currentId ? <span className="gw-chat-title" title={chat.title}>{chat.title}</span> :
          <button className="gw-text gw-chat-title" type="button" title={chat.title} onClick={() => nav.toThread(chat.id)}>{chat.title}</button>}
        <small className="gw-muted">{chat.archived ? "Архив" : threadStatus[chat.status] ?? chat.status}
          {chat.id === currentId && " · Этот чат"}</small>
        {chat.currentRequest && <p className="gw-current-request gw-muted" title={chat.currentRequest}>{chat.currentRequest}</p>}
      </li>)}
    </ul>
  </section>;
}

function WorkDetail({ item, threadId, linked, update, unresolved }: {
  item: Target; threadId: string; linked: boolean; update(saved: SavedItem[]): void; unresolved: boolean;
}) {
  const nav = useBbNavigate();
  const { data, error, isLoading, refetch } = useQuery({ contract: api, method: "detail",
    input: { projectId: item.projectId, iid: item.iid, kind: item.kind } });
  const { mutate, isPending } = useMutation({ contract: api, method: "setThreadLink" });
  const applying = useRef(false);
  const [feedback, setFeedback] = useState("");
  const fromList = "title" in item ? item as SavedItem : null;
  const selected = data?.entry ?? fromList;
  const note = data?.notes.find(({ unresolved }) => unresolved) ??
    (unresolved ? data?.notes.find(({ system }) => !system) : undefined);

  async function changeLink() {
    if (applying.current) return;
    applying.current = true;
    setFeedback("");
    try {
      const next = await mutate({ threadId, item: { projectId: item.projectId, iid: item.iid, kind: item.kind }, linked: !linked });
      update(next);
      setFeedback(linked ? "Связь удалена." : "Чат привязан к карточке.");
    } catch { setFeedback("Не удалось изменить связь. Попробуйте ещё раз."); }
    finally { applying.current = false; }
  }

  return <section className="gw-detail" aria-label="Выбранная работа">
    <header className="gw-detail-heading">
      {selected && <Signal item={selected} />}
      <div>
        <p className="gw-muted">{selected?.project ?? "GitLab"} <code>{refOf(item)}</code></p>
        {selected && <h2>{selected.title}</h2>}
        {selected && <p className="gw-muted">{stateOf(selected)}{data?.entry.branch && " · " + data.entry.branch}</p>}
      </div>
    </header>
    <div className="gw-actions">
      <button type="button" disabled={isPending || (!linked && !data)} onClick={() => void changeLink()}>
        <Icon name={linked ? "Unlink" : "Link"} aria-hidden="true" />
        {isPending ? "Сохраняем…" : linked ? "Отвязать этот чат" : "Связать с этим чатом"}
      </button>
      <button type="button" onClick={() => nav.toPluginPanel(panelPath, { subPath: [item.projectId, item.kind, item.iid].join(":") })}>
        Полная карточка
      </button>
    </div>
    {feedback && <p className="gw-muted" role="status">{feedback}</p>}
    <LinkedChats item={item} currentId={threadId} />
    {isLoading && <p className="gw-muted" role="status">Загружаем карточку…</p>}
    {error && <p className="gw-muted" role="alert">Карточка пока недоступна. <button type="button" className="gw-text"
      onClick={() => void refetch().catch(() => {})}>Повторить</button></p>}
    {note && <section className="gw-context">
      <h3>{note.unresolved ? "Открытое замечание" : "Последний комментарий"}</h3>
      <p><strong>@{note.author}</strong> {note.body}</p>
    </section>}
    {!note && data?.description.trim() && <section className="gw-context"><h3>Что делаем</h3>
      <p>{data.description.slice(0, 450)}{data.description.length > 450 ? "…" : ""}</p>
    </section>}
  </section>;
}

export function ThreadWork({ threadId }: { threadId: string }) {
  const nav = useBbNavigate();
  const incoming = useFixedTabTarget(workTab);
  const { feed, links, current, rows } = useWork(threadId);
  const [filter, setFilter] = useState("");
  const [selected, select] = useState<Target | null>(() => incoming?.target ?? null);
  const [draftLinks, setDraftLinks] = useState<SavedItem[] | null>(null);
  const saved = draftLinks ?? links.data ?? [];
  useEffect(() => { if (links.data) setDraftLinks(null); }, [links.data]);
  useEffect(() => { if (incoming) select(incoming.target); }, [incoming?.sequence]);
  const linkedKeys = new Set(saved.map(targetKey));
  const allByKey = new Map(rows.map((entry) => [targetKey(entry), entry]));
  const search = filter.trim().toLowerCase();
  const poolByKey = new Map(saved.map((item) => [targetKey(item), allByKey.get(targetKey(item)) ?? item]));
  for (const entry of search ? rows : current) poolByKey.set(targetKey(entry), entry);
  const pool = [...poolByKey.values()];
  const items = pool.filter((item) =>
    !search || [item.title, item.project, refOf(item), item.project + refOf(item)].some((value) => value.toLowerCase().includes(search)));
  const chosen = selected ?? items[0] ?? null;
  const item = chosen ? poolByKey.get(targetKey(chosen)) ?? chosen : null;
  return <div className="gw-pane gw-theme">
    <section className="gw-list" aria-label="Активные карточки GitLab">
      <header><label><Icon name="Search" aria-hidden="true" />
        <input type="search" placeholder="Тикет, МР или название" aria-label="Найти карточку GitLab"
          value={filter} onChange={(event) => setFilter(event.target.value)} />
      </label></header>
      {!feed.data && !feed.error && <p className="gw-muted" role="status">Загружаем ленту…</p>}
      {feed.error && <p className="gw-muted" role="alert">Лента недоступна. <button className="gw-text" type="button"
        onClick={() => void feed.refetch().catch(() => {})}>Повторить</button></p>}
      {feed.data?.state === "setup" && <p className="gw-muted">Укажите хост GitLab. <button className="gw-text" type="button"
        onClick={() => nav.experimental_toSettings()}>Настройки</button></p>}
      {feed.data?.state === "stale" && <p className="gw-muted">Показана сохранённая лента.</p>}
      {feed.data?.state === "error" && <p className="gw-muted" role="alert">GitLab недоступен.</p>}
      {links.error && <p className="gw-muted" role="alert">Связи чата недоступны. <button className="gw-text" type="button"
        onClick={() => void links.refetch().catch(() => {})}>Повторить</button></p>}
      {!items.length && (feed.data?.state === "ready" || feed.data?.state === "stale") && (
        <p className="gw-muted">{search ? "Карточки не найдены." : "Активных карточек нет."}</p>
      )}
      {items.slice(0, 80).map((entry) => <button className="gw-row" type="button" key={targetKey(entry)}
        aria-current={semanticallySame(chosen, entry) ? "true" : undefined} title={labelOf(entry)} onClick={() => select(entry)}>
        <Signal item={entry} />
        <span className="gw-row-label"><strong>{entry.title}</strong><small>{entry.project}{refOf(entry)} · {stateOf(entry)}</small></span>
        {linkedKeys.has(targetKey(entry)) && <Icon className="gw-link-mark" name="Link" aria-label="Связан с этим чатом" />}
      </button>)}
    </section>
    {item && <WorkDetail key={targetKey(item)} item={item} threadId={threadId} linked={linkedKeys.has(targetKey(item))}
      update={setDraftLinks} unresolved={Boolean("pending" in item && item.pending)} />}
  </div>;
}
