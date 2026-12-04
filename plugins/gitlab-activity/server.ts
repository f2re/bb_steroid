import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { api, hostApi, hostname, targetKey, type Analysis, type Checkout, type Detail, type Feed } from "./contract.ts";
import { analysisPrompt } from "./analysis-prompt.ts";
import { createThreadLinks } from "./thread-links.ts";

const POLL = 150_000;
const CACHE = "feed-v1";
const projectFilter = /^[\w.-]+(?:\/[\w.-]+)+$/;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    gitlabHost: { type: "string", label: "Хост GitLab", description: "Имя хоста с активным входом через glab на основной машине BB.", default: "" },
    projects: { type: "string", label: "Проекты для обзора", description: "До шести полных путей group/project через запятую. Открытые задачи проектов войдут в ленту.", default: "" },
  });
  const links = createThreadLinks(bb, async () => (await settings.get()).gitlabHost.trim().toLowerCase(), fetchDetail);
  const hostClient = bb.hosts.experimental_client({ contract: hostApi });
  const life = new AbortController();
  bb.onDispose(() => life.abort());
  bb.agents.configure(() => ({ tools: [], skills: [] }));
  let cached: { key: string; data: Feed } | null = null;
  let refreshedAt = 0;
  let refreshJob: Promise<Feed> | null = null;
  const running = new Map<string, Analysis>();
  const pendingNotes = new Map<string, Promise<Awaited<ReturnType<typeof postComment>>>>();
  const preview = new Map<string, { expires: number; result: Promise<Detail> }>();
  const signalFor = (ms: number) => AbortSignal.any([life.signal, AbortSignal.timeout(ms)]);
  const getPrimaryHost = async (signal: AbortSignal) => {
    const { primaryHostId } = await bb.sdk.system.config({ signal });
    if (!primaryHostId) throw new Error("Основная машина BB недоступна.");
    return primaryHostId;
  };

  async function workspaces(host: string, signal: AbortSignal) {
    const [envs, threads, projects] = await Promise.all([
      bb.sdk.environments.list({ limit: 100, status: "ready", signal }),
      bb.sdk.threads.list({ limit: 150, archived: false, signal }),
      bb.sdk.projects.list({ includePersonal: true, signal }),
    ]);
    const names = new Map(projects.map((project) => [project.id, project.kind === "personal" ? "Личный проект" : project.name]));
    const eligible = envs.filter((env) => env.isWorktree || env.isGitRepo || env.branchName);
    const checkouts: Checkout[] = [];
    const observedKeys = new Set<string>();
    const localItems = new Map<string, Checkout>();
    for (let i = 0; i < eligible.length && i < 32; i += 6) {
      const found = await Promise.all(eligible.slice(i, Math.min(i + 6, 32)).map(async (env): Promise<Checkout> => {
        const actual = env.path && env.hostId ? await hostClient.call("worktree", { path: env.path, host },
          { hostId: env.hostId, signal }).catch(() => null) : null;
        const chats = threads.filter((thread) => thread.environmentId === env.id && thread.visibility === "visible")
          .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8)
          .map(({ id, title, updatedAt, status }) => ({ id, title: title ?? "Без названия", updatedAt, status }));
        const checkout: Checkout = {
          id: env.id, projectId: env.projectId, project: names.get(env.projectId) ?? "Проект BB",
          repo: actual?.repo ?? null, branch: actual?.branch ?? env.branchName,
          label: env.name ?? "Рабочая копия", status: env.status, worktree: env.isWorktree,
          updatedAt: Math.max(env.updatedAt, chats[0]?.updatedAt ?? 0), chats, origin: "bb", lastCommitAt: null,
        };
        if (actual?.repo) {
          const source = env.hostId + ":" + actual.repo + ":";
          observedKeys.add(source + actual.key);
          for (const tree of actual.trees) {
            const id = source + tree.key;
            localItems.set(id, { ...checkout, id, origin: "git-tree", label: tree.name, branch: tree.branch,
              status: "local", worktree: true, chats: [], updatedAt: 0 });
          }
          for (const branch of actual.branches) {
            const id = source + "branch:" + branch.name;
            localItems.set(id, { ...checkout, id, origin: "git-branch", label: branch.name, branch: branch.name,
              status: "local", worktree: false, chats: [], updatedAt: branch.lastCommitAt, lastCommitAt: branch.lastCommitAt });
          }
        }
        return checkout;
      }));
      checkouts.push(...found);
    }
    for (const [key, item] of localItems) {
      if (item.origin === "git-tree" && !observedKeys.has(key)) checkouts.push(item);
    }
    for (const item of localItems.values()) {
      if (item.origin === "git-branch" && !checkouts.some((tree) => tree.repo === item.repo && tree.branch === item.branch)) {
        checkouts.push(item);
      }
    }
    return checkouts.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 90);
  }

  async function collect(): Promise<Feed> {
    const config = await settings.get();
    const host = config.gitlabHost.trim().toLowerCase();
    const projects = [...new Set(config.projects.split(/[,\n]/).map((part) => part.trim()).filter((part) => projectFilter.test(part)))].slice(0, 6);
    const key = digest([host, projects]);
    const empty: Feed = { host, state: host ? "error" : "setup", user: null, syncedAt: null, entries: [], branches: [], checkouts: [], warnings: [] };
    if (!host) return empty;
    if (!hostname.safeParse(host).success) return { ...empty, warnings: ["Укажите имя хоста без схемы и пути."] };
    const signal = signalFor(95_000);
    const prior = cached?.key === key ? cached : await bb.storage.kv.get<{ key: string; data: Feed }>(CACHE);
    const [remote, local] = await Promise.allSettled([
      getPrimaryHost(signal).then((hostId) => hostClient.call("sync", { host, projects }, { hostId, signal })),
      workspaces(host, signal),
    ]);
    const previous = prior?.key === key ? prior.data : empty;
    const data: Feed = remote.status === "fulfilled" ? {
      host, state: "ready", user: remote.value.user, syncedAt: Date.now(),
      entries: remote.value.entries.slice(0, 220), branches: remote.value.branches,
      checkouts: local.status === "fulfilled" ? local.value : previous.checkouts,
      warnings: [...remote.value.warnings, ...(local.status === "rejected" ? ["Рабочие копии BB временно недоступны."] : [])],
    } : {
      ...previous, state: previous.syncedAt ? "stale" : "error",
      checkouts: local.status === "fulfilled" ? local.value : previous.checkouts,
      warnings: ["GitLab недоступен. Проверьте хост и вход через glab на основной машине BB."],
    };
    const current = await settings.get();
    if (current.gitlabHost === config.gitlabHost && current.projects === config.projects && !life.signal.aborted) {
      cached = { key, data };
      if (data.state === "ready") await bb.storage.kv.set(CACHE, { key, data }).catch(() => {});
    }
    return data;
  }

  function refresh() {
    if (refreshJob) return refreshJob;
    refreshJob = collect().finally(() => { refreshedAt = Date.now(); refreshJob = null; });
    return refreshJob;
  }

  async function feed() {
    if (cached && Date.now() - refreshedAt < POLL) return cached.data;
    const config = await settings.get();
    if (!config.gitlabHost.trim()) return collect();
    return refresh();
  }

  async function fetchDetail(input: Parameters<typeof targetKey>[0]) {
    const { gitlabHost } = await settings.get();
    const host = hostname.parse(gitlabHost.trim().toLowerCase());
    const key = host + ":" + targetKey(input);
    const item = preview.get(key);
    if (item && item.expires > Date.now()) return item.result;
    const signal = signalFor(45_000);
    const result = getPrimaryHost(signal).then((hostId) => hostClient.call("inspect", { ...input, host }, { hostId, signal }));
    if (preview.size >= 64) preview.delete(preview.keys().next().value!);
    preview.set(key, { expires: Date.now() + 60_000, result });
    void result.catch(() => { if (preview.get(key)?.result === result) preview.delete(key); });
    return result;
  }

  async function postComment(input: typeof api.comment.input._output) {
    const { gitlabHost } = await settings.get();
    const host = hostname.parse(gitlabHost.trim().toLowerCase());
    const signal = signalFor(28_000);
    const result = await hostClient.call("post", { ...input, host }, { hostId: await getPrimaryHost(signal), signal });
    preview.delete(host + ":" + targetKey(input));
    bb.rpc.experimental_invalidate([targetKey(input)]);
    return result;
  }

  const ready = new Map<string, Analysis>();
  async function analyze(input: typeof api.analyze.input._output) {
    const source = input.target ? await fetchDetail(input.target) : await feed();
    if ("state" in source && source.state !== "ready" && source.state !== "stale") throw new Error("Нет данных GitLab для разбора.");
    const evidence = "entry" in source ? {
      entry: source.entry, description: source.description.slice(0, 3300),
      notes: source.notes.filter(({ system }) => !system).slice(0, 8), related: source.related.slice(0, 8),
      pipeline: source.pipeline, children: source.children.slice(0, 10), warnings: source.warnings,
    } : {
      user: source.user, host: source.host,
      entries: source.entries.slice(0, 22).map(({ title, project, iid, kind, state, reasons, note, pending, updatedAt }) =>
        ({ title, project, iid, kind, state, reasons, note, pending, updatedAt })),
      branches: source.branches.slice(0, 12), checkouts: source.checkouts.slice(0, 12), warnings: source.warnings,
    };
    const signature = digest([input.model, evidence]);
    const inProgress = running.get(signature);
    if (inProgress) return inProgress;
    const result: Analysis = { signature, phase: "waiting", answer: null };
    running.set(signature, result);
    try {
      const previous = ready.get(signature) ?? await bb.storage.kv.get<Analysis>("analysis:" + signature);
      if (previous?.phase === "ready") {
        ready.set(signature, previous);
        running.delete(signature);
        bb.rpc.experimental_invalidate([signature]);
        return previous;
      }
      if (running.size > 3) throw new Error("Уже выполняются три разбора.");
      const signal = signalFor(150_000);
      const [hostId, projects] = await Promise.all([getPrimaryHost(signal), bb.sdk.projects.list({ includePersonal: true, signal })]);
      const personal = projects.find((project) => project.kind === "personal");
      if (!personal) throw new Error("Личный проект BB недоступен.");
      const { providerId, model, reasoningLevel, serviceTier } = input.model;
      const worker = await bb.sdk.threads.spawn({
        projectId: personal.id, environment: { type: "host", hostId, workspace: { type: "personal" } },
        visibility: "hidden", title: "Разбор ленты GitLab", providerId, model,
        ...(reasoningLevel ? { reasoningLevel } : {}), ...(serviceTier ? { serviceTier } : {}),
        input: [{ type: "text", text: analysisPrompt(evidence), visibility: "agent-only", mentions: [] }],
      });
      void (async () => {
        let final: Analysis = { ...result, phase: "failed" };
        try {
          const wait = new AbortController();
          try {
            const waited = await Promise.race((["idle", "error"] as const).map((status) => bb.sdk.threads.wait({
              threadId: worker.id, status, timeoutMs: 140_000, signal: AbortSignal.any([wait.signal, signal]),
            })));
            if (waited.target.kind !== "status" || waited.target.status !== "idle") throw new Error("Worker failed");
          } finally { wait.abort(); }
          const { output } = await bb.sdk.threads.output({ threadId: worker.id, signal });
          if (output?.trim()) final = { ...result, phase: "ready", answer: output.trim().slice(0, 4000) };
        } catch {}
        if (life.signal.aborted) return;
        ready.set(signature, final);
        if (ready.size > 30) ready.delete(ready.keys().next().value!);
        if (final.phase === "ready") {
          await bb.storage.kv.set("analysis:" + signature, final).catch(() => {});
        } else {
          await bb.sdk.threads.stop({ threadId: worker.id, signal: signalFor(8000) }).catch(() => {});
        }
        running.delete(signature);
        bb.rpc.experimental_invalidate([signature]);
        await bb.sdk.threads.archive({ threadId: worker.id, signal: signalFor(8000) }).catch(() => {});
      })().catch(() => {});
      return result;
    } catch (error) {
      running.delete(signature);
      ready.set(signature, { ...result, phase: "failed" });
      bb.rpc.experimental_invalidate([signature]);
      throw error;
    }
  }

  settings.onChange(() => {
    cached = null;
    preview.clear();
    bb.rpc.experimental_invalidateAll();
  });
  bb.background.service("gitlab-activity-sync", {
    async start(signal) {
      while (!signal.aborted) {
        await delay(POLL, undefined, { signal }).catch(() => {});
        if (!signal.aborted && (await settings.get()).gitlabHost.trim()) {
          await refresh().catch(() => {});
          bb.rpc.experimental_invalidate(["feed"]);
        }
      }
    },
  });
  bb.rpc.register(api, {
    feed,
    async refresh() {
      const data = await refresh();
      bb.rpc.experimental_invalidate(["feed"]);
      return { ok: data.state === "ready" };
    },
    detail: fetchDetail,
    threadLinks: ({ threadId }) => links.threadLinks(threadId),
    linkedChats: (item, { experimental_signal: signal }) => links.linkedChats(item, signal),
    setThreadLink: ({ threadId, item, linked }, { experimental_signal: signal }) => links.set(threadId, item, linked, signal),
    comment(input) {
      const key = digest(input);
      const old = pendingNotes.get(key);
      if (old) return old;
      const result = postComment(input).finally(() => pendingNotes.delete(key));
      pendingNotes.set(key, result);
      return result;
    },
    analyze,
    async analysis({ signature }) {
      return running.get(signature) ?? ready.get(signature) ?? await bb.storage.kv.get<Analysis>("analysis:" + signature) ?? null;
    },
  });
}
