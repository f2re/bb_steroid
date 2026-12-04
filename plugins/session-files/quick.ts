import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { quick, sameSettings, type Explanation } from "./quick-contract.ts";
import { buildFileExplanationPrompt, rankRelatedFiles } from "./explain-prompt.ts";
import { buildSessionExplanationPrompt, representativeFiles } from "./session-prompt.ts";
import { createBatchReview, waitForAnswer } from "./batch-review.ts";
import { MAX_SESSION_DIFFS } from "./session-prompt.ts";
import type { Change, SessionIndex } from "./contract.ts";
import { changeRevisions, createReviewStore, reviewKey } from "./review-store.ts";

type Request = z.infer<(typeof quick)["requestExplanation"]["input"]>;
type History = (threadId: string, path: string, signal: AbortSignal) => Promise<{ changes: Change[]; partial: boolean }>;

export function registerQuickExplanations(bb: BbPluginApi, dependencies: {
  getFile: History;
  getIndex(threadId: string, signal: AbortSignal): Promise<SessionIndex>;
}) {
  const lifecycle = new AbortController();
  bb.onDispose(() => lifecycle.abort());
  const reviews = createReviewStore(bb);
  const batches = createBatchReview(bb, reviews, lifecycle.signal);
  const pending = new Map<string, Promise<Explanation>>();
  const jobPhase = (phase: Explanation["phase"], id: string) =>
    phase === "waiting" && id.startsWith("batch-") && !batches.isRunning(id) ? "failed" : phase;

  function monitor(threadId: string, result: Explanation, pathLimit: number) {
    void waitForAnswer(bb, result.workerId, lifecycle.signal).then(
      (answer) => {
        if (!lifecycle.signal.aborted) reviews.update(threadId, { ...result, phase: "ready", markdown: answer.slice(0, pathLimit) });
      },
      () => {
        if (!lifecycle.signal.aborted) reviews.update(threadId, { ...result, phase: "failed" });
      },
    ).catch((error) => bb.log.warn(`Не удалось сохранить разбор: ${String(error)}`));
  }
  for (const { threadId, result } of reviews.waiting()) monitor(threadId, result, 12_000);

  async function contextMessages(threadId: string, filePath: string | null, signal: AbortSignal) {
    const { rows } = await bb.sdk.threads.timeline({ threadId, segmentLimit: "10", signal });
    const messages = rows.flatMap((row) => row.kind === "turn" && row.children ? row.children : [row])
      .flatMap((row) => row.kind === "conversation" && row.text
        ? [{ role: row.role, text: row.text.slice(0, 1800) }] : []);
    if (!filePath) return messages.slice(-8);
    const fileName = filePath.split("/").at(-1)!.toLowerCase();
    const mentionsFile = messages.filter(({ text }) => text.toLowerCase().includes(fileName));
    const selected = new Set([...messages.slice(-4), ...mentionsFile.slice(-2)]);
    return messages.filter((message) => selected.has(message));
  }

  async function firstUserRequests(threadId: string, signal: AbortSignal) {
    const rows = await bb.sdk.threads.events.list({
      threadId, types: ["client/turn/requested"], order: "asc", limit: "12", signal,
    });
    return rows.flatMap((row) => row.type === "client/turn/requested" && row.data.initiator === "user"
      ? [row.data.input.flatMap((part) => part.type === "text" && part.visibility !== "agent-only" ? [part.text] : []).join("\n")]
      : []).filter(Boolean).slice(0, 4);
  }

  async function sessionPrompt(threadId: string, index: SessionIndex, context: string, configuredRules: string,
    messages: Awaited<ReturnType<typeof contextMessages>>,
    evidence: { requests: string[]; workspaceRules: string | null }, signal: AbortSignal, batch = false) {
    const selected = representativeFiles(index.files);
    const histories: Awaited<ReturnType<typeof dependencies.getFile>>[] = [];
    for (let i = 0; i < selected.length; i += 6) {
      const group = await Promise.all(selected.slice(i, i + 6).map(({ path }) =>
        dependencies.getFile(threadId, path, signal).catch(() => ({ changes: [], partial: true }))));
      histories.push(...group);
      signal.throwIfAborted();
    }
    return buildSessionExplanationPrompt({
      index, context, configuredRules, messages, ...evidence, batch,
      histories: histories.map((history, i) => ({ path: selected[i].path, ...history })),
    });
  }

  async function request(input: Request, key: string, signal: AbortSignal): Promise<Explanation> {
    const { threadId, path, providerId, model, reasoningLevel, serviceTier, context } = input;
    const { getFile, getIndex } = dependencies;
    const [thread, index] = await Promise.all([
      bb.sdk.threads.get({ threadId, signal }), getIndex(threadId, signal),
    ]);
    if (thread.visibility !== "visible") throw new Error("Переписка недоступна.");
    const revisions = changeRevisions(index);
    const signature = path === null ? revisions.all : revisions.files.get(path);
    if (!signature || !index.files.length) throw new Error("Нет сохранённых правок для разбора.");
    const settings = { providerId, model, reasoningLevel, serviceTier, context };
    const previous = reviews.get(key);
    if (previous) {
      const phase = jobPhase(previous.result.phase, previous.result.workerId);
      if (phase === "waiting" || (phase === "ready" && previous.signature === signature &&
          (!input.useNewSettings || sameSettings(previous.result.settings, settings)))) return previous.result;
    }
    if (!thread.environmentId) throw new Error("Рабочая папка недоступна.");
    const [environment, history, messages, configuredRules, requests, projects] = await Promise.all([
      bb.sdk.environments.get({ environmentId: thread.environmentId, signal }),
      path === null ? null : getFile(threadId, path, signal),
      contextMessages(threadId, path, signal).catch(() => []),
      path === null ? bb.sdk.plugins.callRpc({
        pluginId: "zones-review", method: "scopeForSession", input: {},
        outputSchema: z.object({ rules: z.string().max(12_000) }), signal,
      }).then(({ rules }) => rules).catch(() => "") : "",
      path === null ? firstUserRequests(threadId, signal).catch(() => []) : [],
      bb.sdk.projects.list({ includePersonal: true, signal }),
    ]);
    if (!environment.hostId) throw new Error("Рабочая папка недоступна.");
    const analysisProject = projects.find((project) => project.kind === "personal");
    if (!analysisProject) throw new Error("Личный проект BB недоступен.");
    const base = {
      projectId: analysisProject.id,
      environment: { type: "host", hostId: environment.hostId, workspace: { type: "personal" } },
      title: path === null ? "Разбор всех правок" : "Объяснение правок",
      ...(thread.archivedAt === null && thread.projectId === analysisProject.id ? { lifecycleOwnerThreadId: thread.id } : {}),
      visibility: "hidden",
      providerId, model,
      ...(reasoningLevel ? { reasoningLevel } : {}),
      ...(serviceTier ? { serviceTier } : {}),
      permissionMode: "accept-edits",
      pluginMetadata: { sourceThreadId: threadId },
    } as const;
    const workspaceRules = path === null && environment.path
      ? await bb.sdk.files.read({
        rootPath: environment.path, path: environment.path.replace(/[\\/]$/, "") + "/AGENTS.md",
        hostId: environment.hostId, signal,
      }).then((file) => file.contentEncoding === "utf8" ? file.content.slice(0, 4000) : null).catch(() => null)
      : null;
    const evidence = { requests, workspaceRules };
    signal.throwIfAborted();
    if (path === null && index.files.length >= MAX_SESSION_DIFFS) {
      return batches.start({
        key, signature, settings, threadId, files: index.files, base,
        prompt: (files, signal) => sessionPrompt(threadId, { ...index, files }, context, configuredRules, messages, evidence, signal, true),
      });
    }

    let prompt: string;
    if (path === null) {
      prompt = await sessionPrompt(threadId, index, context, configuredRules, messages, evidence, signal);
    } else {
      if (!history?.changes.length) throw new Error("Нет сохранённых правок этого файла.");
      const related = rankRelatedFiles(path, index.files).slice(0, 22);
      const neighborHistory = await Promise.all(related.slice(0, 4).map(async ({ path }) => {
        const history = await getFile(threadId, path, signal).catch(() => null);
        return { path, changes: history?.changes };
      }));
      prompt = buildFileExplanationPrompt({
        path, changes: history.changes, messages, context, partial: history.partial || index.partial,
        relatedFiles: [...neighborHistory, ...related.slice(4).map(({ path }) => ({ path }))],
      });
    }
    signal.throwIfAborted();

    const worker = await bb.sdk.threads.spawn({
      ...base,
      input: [
        { type: "text", mentions: [], visibility: "agent-only", text: prompt },
        { type: "text", mentions: [], text: path === null
          ? "Summarize all recorded changes and review responsibility boundaries. Answer in Russian."
          : "Explain the selected file's role in this change. Answer in Russian." },
      ],
    });
    const job: Explanation = { workerId: worker.id, model, phase: "waiting", markdown: null, settings };
    reviews.start(threadId, key, signature, job);
    monitor(threadId, job, path === null ? 12_000 : 1600);
    return job;
  }

  bb.rpc.register(quick, {
    requestExplanation(input) {
      const key = reviewKey(input.threadId, input.path);
      const existing = pending.get(key);
      if (existing) return existing;
      const signal = AbortSignal.any([lifecycle.signal, AbortSignal.timeout(60_000)]);
      const work = request(input, key, signal).finally(() => { pending.delete(key); });
      pending.set(key, work);
      return work;
    },
    explanation(input): Explanation {
      const job = reviews.get(reviewKey(input.threadId, input.path))?.result;
      if (job?.workerId !== input.workerId) {
        return { workerId: input.workerId, model: "", phase: "failed", markdown: null };
      }
      return { ...job, phase: jobPhase(job.phase, job.workerId) };
    },
  });

  bb.events.on("thread.deleted", async ({ thread }) => {
    if (thread.visibility === "visible") {
      for (const key of await bb.storage.kv.list("explain:" + thread.id + ":")) await bb.storage.kv.delete(key);
    }
  });

  return {
    statuses(threadId: string, index: SessionIndex) {
      const revisions = changeRevisions(index);
      const paths = [null, ...revisions.files.keys()];
      const rows = new Map(reviews.entries(threadId).map((row) => [row.key, row]));
      return paths.flatMap((path) => {
        const row = rows.get(reviewKey(threadId, path));
        if (!row) return [];
        const phase = jobPhase(row.phase, row.id);
        const revision = path === null ? revisions.all : revisions.files.get(path);
        return [{ path, workerId: row.id, phase: phase === "ready" && row.signature !== revision ? "stale" as const : phase }];
      });
    },
  };
}
