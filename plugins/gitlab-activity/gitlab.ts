import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { z } from "zod";
import { targetKey, type Detail, type Entry, type Note, type Remote, type Target } from "./contract.ts";

const person = z.object({ id: z.number(), username: z.string() });
const record = z.object({
  iid: z.number().int().positive(), project_id: z.number().int().positive(), title: z.string(),
  web_url: z.string().optional(), updated_at: z.string().optional(), state: z.string(),
  issue_type: z.string().optional(), source_branch: z.string().nullish(), source_project_id: z.number().int().positive().nullish(),
  target_branch: z.string().nullish(), draft: z.boolean().optional(), has_conflicts: z.boolean().optional(),
  detailed_merge_status: z.string().optional(), description: z.string().nullish(),
  task_completion_status: z.object({ count: z.number().int().nonnegative(), completed_count: z.number().int().nonnegative() }).nullish(),
  head_pipeline: z.object({ status: z.string() }).nullish(), merge_requests_count: z.number().optional(),
  assignee: person.nullish(), assignees: z.array(person).nullish(),
});
const todo = z.object({
  action_name: z.string(), target_type: z.string(), target_url: z.string(), target: z.unknown(),
  body: z.string().nullish(), updated_at: z.string(),
});
const projectInfo = z.object({ id: z.number(), path_with_namespace: z.string(), web_url: z.string(), default_branch: z.string().nullish() });
const push = z.object({
  project_id: z.number().int().positive(), created_at: z.string(),
  push_data: z.object({ ref: z.string().nullable(), ref_type: z.string(), action: z.string() }),
});
const commentEvent = z.object({
  project_id: z.number().int().positive(), created_at: z.string(),
  note: z.object({
    noteable_type: z.enum(["Issue", "MergeRequest"]), noteable_iid: z.number().int().positive(),
    system: z.boolean().optional(),
  }),
});
const rawNote = z.object({
  id: z.number().int().positive(), author: person, body: z.string(), created_at: z.string(),
  system: z.boolean(), resolvable: z.boolean().optional(), resolved: z.boolean().optional(),
});
const PAGE = 50;
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

export function gitlabApi(host: string, endpoint: string, signal: AbortSignal, input?: object, fields: string[] = []): Promise<unknown> {
  const args = ["api", "--hostname", host, ...(input ? ["--method", "POST", "--header", "Content-Type: application/json", "--input", "-"] : []), endpoint,
    ...fields.flatMap((field) => ["-f", field])];
  const env = { ...process.env, GLAB_NO_PROMPT: "true", NO_COLOR: "1" };
  for (const key of ["GITLAB_TOKEN", "GLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN", "CI_JOB_TOKEN", "GITLAB_HOST", "GL_HOST"]) {
    delete (env as NodeJS.ProcessEnv)[key];
  }
  return new Promise((resolve, reject) => {
    const child = spawn("glab", args, { cwd: tmpdir(), env, signal: AbortSignal.any([signal, AbortSignal.timeout(18_000)]),
      stdio: [input ? "pipe" : "ignore", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout!.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 12 * 1024 * 1024) child.kill();
      else chunks.push(chunk);
    });
    child.once("error", () => reject(new Error("GitLab CLI недоступен на машине BB.")));
    child.once("close", (code) => {
      if (code !== 0) return reject(new Error("GitLab не ответил. Проверьте подключение glab и права доступа."));
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch { reject(new Error("GitLab вернул нечитаемый ответ.")); }
    });
    child.stdin?.on("error", () => {});
    if (input) child.stdin?.end(JSON.stringify(input));
  });
}

function sameHostUrl(value: string | undefined, host: string) {
  try {
    const url = new URL(value ?? "");
    if (url.protocol === "https:" && url.host.toLowerCase() === host.toLowerCase() && !url.username && !url.password) return url;
  } catch {}
  return null;
}

export function toEntry(value: unknown, kind: Target["kind"], host: string, fallbackUrl?: string): Entry | null {
  const parsed = record.safeParse(value);
  if (!parsed.success) return null;
  const item = parsed.data;
  const url = sameHostUrl(item.web_url, host) ?? sameHostUrl(fallbackUrl, host);
  const project = (url?.pathname.split("/-/")[0].slice(1) ?? "") || String(item.project_id);
  const state = item.state === "opened" && item.draft ? "draft"
    : item.state === "opened" && item.has_conflicts ? "conflict"
    : item.state === "opened" && item.detailed_merge_status === "discussions_not_resolved" ? "discussion" : item.state;
  return {
    kind: kind !== "mr" && item.issue_type === "task" ? "task" : kind, projectId: item.project_id, iid: item.iid,
    project, title: item.title.slice(0, 400), url: url?.href ?? "", updatedAt: item.updated_at ?? "", state,
    branch: item.source_branch ?? null, sourceProjectId: item.source_project_id ?? (kind === "mr" ? item.project_id : null),
    targetBranch: item.target_branch ?? null, reasons: [], pending: false, note: null,
    tasks: item.task_completion_status?.count ?? 0, completed: item.task_completion_status?.completed_count ?? 0,
  };
}

const reasonByAction: Record<string, string> = {
  assigned: "Назначено мне", mentioned: "Упомянули меня", directly_addressed: "Обратились ко мне",
  review_requested: "Запросили проверку", approval_required: "Нужно согласование", marked: "Отмечено мной",
  merge_train_removed: "Исключено из очереди слияния", unmergeable: "Слияние заблокировано",
  build_failed: "Сборка с ошибкой", review_submitted: "Получены замечания",
};

async function page(host: string, path: string, signal: AbortSignal, size = PAGE) {
  const data = await gitlabApi(host, path + (path.includes("?") ? "&" : "?") + "per_page=" + size, signal);
  return z.array(z.unknown()).parse(data);
}

export function mergeEntry(old: Entry | undefined, incoming: Entry): Entry {
  if (!old) return incoming;
  const newer = incoming.updatedAt > old.updatedAt ? incoming : old;
  return {
    ...newer, branch: newer.branch ?? old.branch ?? incoming.branch, url: newer.url || old.url || incoming.url,
    reasons: [...new Set([...old.reasons, ...incoming.reasons])],
    pending: old.pending || incoming.pending,
    note: old.pending && !incoming.pending ? old.note : incoming.note ?? old.note,
  };
}

export async function sync(host: string, projects: string[], signal: AbortSignal): Promise<Remote> {
  const me = person.parse(await gitlabApi(host, "user", signal));
  const output = new Map<string, Entry>();
  const warnings: string[] = [];
  const sort = "&order_by=updated_at&sort=desc";
  const sources = [
    { kind: "issue", query: "issues?scope=assigned_to_me", reason: "Назначено мне" },
    { kind: "issue", query: "issues?scope=created_by_me", reason: "Создано мной" },
    { kind: "mr", query: "merge_requests?scope=created_by_me", reason: "Мой МР" },
    { kind: "mr", query: "merge_requests?scope=assigned_to_me", reason: "Назначено мне" },
    { kind: "mr", query: "merge_requests?scope=all&reviewer_id=" + me.id, reason: "Я проверяющий" },
    ...projects.map((project) => ({ kind: "issue" as const, query: "projects/" + encodeURIComponent(project) + "/issues?state=opened", reason: "Проект" })),
  ] as const;
  function add(item: Entry) {
    const key = targetKey(item);
    output.set(key, mergeEntry(output.get(key), item));
  }
  const scanLists = async () => {
    for (let i = 0; i < sources.length; i += 4) {
      await Promise.all(sources.slice(i, i + 4).map(async ({ query, kind, reason }) => {
        try {
          const first = await page(host, query + sort, signal);
          if (first.length >= PAGE) warnings.push("Некоторые списки ограничены последними 50 записями.");
          for (const data of first) {
            const value = toEntry(data, kind, host);
            if (value) add({ ...value, reasons: [reason] });
          }
        } catch { warnings.push("Недоступен один из списков тикетов или МР."); }
      }));
    }
  };
  const scanTodos = async () => {
    for (const state of ["pending", "done"] as const) {
      try {
        const rows = await page(host, "todos?state=" + state, signal);
        if (rows.length >= PAGE) warnings.push("В ленту вошли последние 50 уведомлений каждого состояния.");
        for (const raw of rows.reverse()) {
          const value = todo.safeParse(raw);
          if (!value.success) continue;
          const item = value.data;
          const kind = item.target_type === "MergeRequest" ? "mr" : item.target_type === "Issue" ? "issue" : null;
          if (!kind) continue;
          const entry = toEntry(item.target, kind, host, item.target_url);
          const snapshot = record.safeParse(item.target);
          const assignment = snapshot.success && (snapshot.data.assignee?.id === me.id ||
            snapshot.data.assignees?.some(({ id }) => id === me.id));
          const reason = item.action_name === "assigned" && !assignment ? "Было назначение" : reasonByAction[item.action_name];
          if (entry) add({ ...entry, reasons: [reason ?? "Уведомление GitLab"],
            updatedAt: item.updated_at > entry.updatedAt ? item.updated_at : entry.updatedAt,
            pending: state === "pending", note: item.body?.slice(0, 500) || null });
        }
      } catch { warnings.push("Недоступны уведомления GitLab."); }
    }
  };
  const branches = new Map<string, Remote["branches"][number]>();
  const scanPushes = async () => {
    try {
      const pushed = await page(host, "events?action=pushed&after=" + daysAgo(180), signal);
      if (pushed.length >= PAGE) warnings.push("Ветки основаны на последних 50 событиях отправки за полгода.");
      const events = pushed.flatMap((raw) => {
        const event = push.safeParse(raw);
        return event.success && event.data.push_data.ref && event.data.push_data.ref_type === "branch" ? [event.data] : [];
      });
      const ids = [...new Set(events.map(({ project_id }) => project_id))].slice(0, 12);
      const projects = new Map<number, z.infer<typeof projectInfo>>();
      for (let start = 0; start < ids.length; start += 4) {
        await Promise.all(ids.slice(start, start + 4).map(async (id) => {
          try { projects.set(id, projectInfo.parse(await gitlabApi(host, "projects/" + id, signal))); } catch {}
        }));
      }
      const seen = new Set<string>();
      for (const event of events) {
        const name = event.push_data.ref!;
        const key = event.project_id + ":" + name;
        if (seen.has(key)) continue;
        seen.add(key);
        const project = projects.get(event.project_id);
        if (!project || project.default_branch === name || event.push_data.action === "removed") continue;
        const url = sameHostUrl(project.web_url, host);
        if (!url) continue;
        branches.set(key, { projectId: event.project_id, project: project.path_with_namespace, name,
          url: url.href.replace(/\/$/, "") + "/-/tree/" + encodeURIComponent(name),
          updatedAt: event.created_at, stale: event.created_at < daysAgo(21) });
      }
    } catch { warnings.push("Недоступна история отправки веток."); }
  };
  const commentEvents = page(host, "events?action=commented&after=" + daysAgo(90), signal, 35).catch(() => {
    warnings.push("Недоступна история ваших комментариев."); return [];
  });
  await Promise.all([scanLists(), scanTodos(), scanPushes()]);
  const missing = new Map<string, Target>();
  for (const value of await commentEvents) {
    const event = commentEvent.safeParse(value);
    if (!event.success || event.data.note.system) continue;
    const item: Target = { kind: event.data.note.noteable_type === "Issue" ? "issue" : "mr",
      iid: event.data.note.noteable_iid, projectId: event.data.project_id };
    const key = targetKey(item);
    const old = output.get(key);
    if (old) add({ ...old, reasons: ["Я комментировал"] });
    else if (missing.size < 10) missing.set(key, item);
  }
  const commentTargets = [...missing.values()];
  for (let i = 0; i < commentTargets.length; i += 4) {
    await Promise.all(commentTargets.slice(i, i + 4).map(async (item) => {
      try {
        const entry = toEntry(await gitlabApi(host, endpointFor(item), signal), item.kind, host);
        if (entry) add({ ...entry, reasons: ["Я комментировал"] });
      } catch {}
    }));
  }
  const entries = [...output.values()].map((entry) => ({ ...entry, reasons: entry.reasons.sort() }))
    .sort((a, b) => Number(b.pending) - Number(a.pending) || b.updatedAt.localeCompare(a.updatedAt) ||
      targetKey(a).localeCompare(targetKey(b)));
  return { user: me.username, entries, branches: [...branches.values()], warnings: [...new Set(warnings)].sort() };
}

const endpointFor = ({ projectId, iid, kind }: Target) => `projects/${projectId}/${kind === "mr" ? "merge_requests" : "issues"}/${iid}`;

const hierarchy = z.object({
  data: z.object({ project: z.object({ workItems: z.object({ nodes: z.array(z.object({
    widgets: z.array(z.object({
      children: z.object({
        nodes: z.array(z.object({ iid: z.string(), title: z.string(), state: z.string(), webUrl: z.string(), workItemType: z.object({ name: z.string() }) })),
        pageInfo: z.object({ hasNextPage: z.boolean() }),
      }).optional(),
    })),
  })) }) }) }),
});
const childrenQuery = `query($path: ID!, $iid: String!) {
  project(fullPath: $path) { workItems(iids: [$iid], first: 1) { nodes { widgets {
    ... on WorkItemWidgetHierarchy { children(first: 20) {
      nodes { iid title state webUrl workItemType { name } }
      pageInfo { hasNextPage }
    } }
  } } } }
}`;

async function childTasks(host: string, parent: Entry, signal: AbortSignal) {
  if (!parent.url || parent.kind === "mr") return { children: [], partial: false };
  const raw = await gitlabApi(host, "graphql", signal, undefined, [
    "query=" + childrenQuery, "path=" + parent.project, "iid=" + parent.iid,
  ]);
  const widgets = hierarchy.parse(raw).data.project.workItems.nodes[0]?.widgets ?? [];
  const childLists = widgets.flatMap(({ children }) => children ? [children] : []);
  let partial = childLists.some(({ pageInfo }) => pageInfo.hasNextPage);
  const children = childLists.flatMap(({ nodes }) => nodes.flatMap((child) => {
    const url = sameHostUrl(child.webUrl, host);
    if (!url || url.pathname.split("/-/")[0].slice(1) !== parent.project) {
      partial = true;
      return [];
    }
    const entry = toEntry({
      iid: Number(child.iid), project_id: parent.projectId, title: child.title, web_url: url.href,
      state: child.state.toLowerCase().replace(/^open$/, "opened"),
      issue_type: child.workItemType.name.toLowerCase(),
    }, "issue", host);
    return entry ? [entry] : [];
  }));
  return { children, partial };
}

function noteFrom(raw: z.infer<typeof rawNote>): Note {
  return { id: raw.id, author: raw.author.username, body: raw.body.slice(0, 1400), at: raw.created_at,
    system: raw.system, unresolved: raw.resolvable === true && raw.resolved === false };
}

export async function inspect(host: string, target: Target, signal: AbortSignal): Promise<Detail> {
  const endpoint = endpointFor(target);
  const value = await gitlabApi(host, endpoint, signal);
  const entry = toEntry(value, target.kind, host);
  if (!entry) throw new Error("Карточка GitLab недоступна.");
  const raw = record.parse(value);
  const warnings: string[] = [];
  const relation = target.kind === "mr" ? "closes_issues" : "related_merge_requests";
  const [notes, related, children] = await Promise.all([
    page(host, endpoint + (target.kind === "mr" ? "/discussions" : "/notes") + "?order_by=created_at&sort=desc", signal, 30).catch(() => {
      warnings.push("Комментарии временно недоступны."); return [];
    }),
    page(host, endpoint + "/" + relation, signal, 20).catch(() => {
      warnings.push("Связанные карточки временно недоступны."); return [];
    }),
    childTasks(host, entry, signal).catch(() => {
      warnings.push("Дочерние задачи GitLab временно недоступны."); return { children: [], partial: false };
    }),
  ]);
  if (notes.length >= 30) warnings.push("Показана часть обсуждений и комментариев.");
  if (children.partial) warnings.push("Показана часть дочерних задач.");
  return {
    entry, description: raw.description?.slice(0, 8000) ?? "", pipeline: raw.head_pipeline?.status ?? null,
    notes: (target.kind === "mr" ? notes.flatMap((value) => {
      const discussion = z.object({ notes: z.array(z.unknown()) }).safeParse(value);
      return discussion.success ? discussion.data.notes : [];
    }) : notes).flatMap((value) => {
      const note = rawNote.safeParse(value);
      return note.success ? [noteFrom(note.data)] : [];
    }).sort((a, b) => Number(b.unresolved) - Number(a.unresolved) || b.at.localeCompare(a.at)).slice(0, 45),
    related: related.flatMap((value) => {
      const item = toEntry(value, target.kind === "mr" ? "issue" : "mr", host);
      return item ? [item] : [];
    }),
    children: children.children, warnings,
  };
}

export async function post(host: string, input: Target & { body: string }, signal: AbortSignal) {
  return noteFrom(rawNote.parse(await gitlabApi(host, endpointFor(input) + "/notes", signal, { body: input.body })));
}
