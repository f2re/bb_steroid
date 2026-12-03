import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { api, capturedReport, historyContract, type Audit, type Change, type FileResult, type HistoryFile, type Trigger } from "./contract.ts";
import { briefWithoutRecordedEdits, buildPrompt, parseAnswer } from "./prompt.ts";
import { readSession } from "./session.ts";

const PER_BATCH = 16;
const SESSION_REVIEW_ID = "session-overview";
type Entry = { thread_id: string; message_id: string; request: string; data: string; worker_id: string | null };

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    automatic: { type: "boolean", label: "Проверять после правок", default: true },
    scopePrompt: {
      type: "string", label: "Правила зон ответственности", experimental_multiline: true,
      experimental_schema: z.string().max(12_000),
      description: "Укажите зоны, владельцев, допустимые переходы и исключения. Можно использовать обычный текст.",
      default: "",
    },
  });
  const db = bb.storage.database();
  bb.storage.migrate(db, [`CREATE TABLE audits (
    thread_id TEXT NOT NULL, message_id TEXT NOT NULL, project_id TEXT,
    happened_at INTEGER NOT NULL, phase TEXT NOT NULL, request TEXT NOT NULL,
    data TEXT NOT NULL, worker_id TEXT, PRIMARY KEY (thread_id, message_id)
  )`, "CREATE INDEX audits_project_time ON audits(project_id, happened_at DESC)"]);
  const session = readSession(bb);
  const host = bb.hosts.experimental_client({ contract: historyContract });
  const next = db.prepare<[], Entry>("SELECT * FROM audits WHERE phase = 'queued' ORDER BY happened_at LIMIT 1");
  const interrupted = db.prepare<[], Entry>("SELECT * FROM audits WHERE phase = 'running'");
  const save = db.prepare("UPDATE audits SET phase=?, data=?, project_id=?, worker_id=? WHERE thread_id=? AND message_id=?");
  const enqueue = db.prepare(`INSERT INTO audits (thread_id,message_id,happened_at,phase,request,data)
    VALUES (?,?,?,'queued',?,?) ON CONFLICT (thread_id,message_id) DO NOTHING`);
  const retry = db.prepare(`UPDATE audits SET phase='queued',request=?,data=?,happened_at=?,worker_id=NULL
    WHERE thread_id=? AND message_id=? AND phase IN ('ready','partial','failed')`);
  const recent = db.prepare<[string], { data: string }>("SELECT data FROM audits WHERE thread_id=? ORDER BY happened_at DESC LIMIT 6");
  const memory = db.prepare<[string], { data: string }>(`SELECT data FROM audits WHERE project_id=?
    AND phase IN ('ready','partial') ORDER BY happened_at DESC LIMIT 16`);

  function publish(threadId: string, value: Audit, projectId: string | null, workerId: string | null = null) {
    save.run(value.phase, JSON.stringify(value), projectId, workerId, threadId, value.messageId);
    bb.rpc.experimental_invalidate([threadId]);
  }

  async function queue(trigger: Trigger, manual = false) {
    const { automatic, scopePrompt } = await settings.get();
    if (!automatic && !manual) return { accepted: false };
    const data: Audit = {
      messageId: trigger.messageId, happenedAt: trigger.happenedAt, phase: "queued",
      scope: trigger.messageId === SESSION_REVIEW_ID ? "session" : "turn",
      agent: null, configured: Boolean(scopePrompt.trim()), files: [], partialInput: false,
    };
    const evidence = JSON.stringify(trigger);
    const payload = JSON.stringify(data);
    const accepted = enqueue.run(trigger.threadId, trigger.messageId, trigger.happenedAt, evidence, payload).changes > 0 ||
      (manual && retry.run(evidence, payload, trigger.happenedAt, trigger.threadId, trigger.messageId).changes > 0);
    if (accepted) bb.rpc.experimental_invalidate([trigger.threadId]);
    return { accepted };
  }

  async function captured(threadId: string, messageId: string, signal: AbortSignal) {
    return bb.sdk.plugins.callRpc({
      pluginId: "task-changes", method: "report", input: { threadId, messageId }, outputSchema: capturedReport, signal,
    });
  }

  async function checkSession(threadId: string) {
    const { accepted } = await queue({
      threadId, messageId: SESSION_REVIEW_ID, happenedAt: Date.now(), request: "", answer: "",
    }, true);
    return { state: accepted ? "queued" as const : "running" as const };
  }

  async function release(threadId: string) {
    await bb.sdk.threads.stop({ threadId, signal: AbortSignal.timeout(12_000) }).catch(() => {});
    await bb.sdk.threads.archive({ threadId, signal: AbortSignal.timeout(12_000) }).catch(() => {});
  }

  async function readAnswer(threadId: string, life: AbortSignal) {
    const stopWaiting = new AbortController();
    const signal = AbortSignal.any([life, stopWaiting.signal, AbortSignal.timeout(150_000)]);
    try {
      const result = await Promise.race((["idle", "error"] as const).map((status) =>
        bb.sdk.threads.wait({ threadId, status, timeoutMs: 150_000, signal })));
      if (result.target.kind !== "status" || result.target.status !== "idle") throw new Error("Worker failed.");
      const { output } = await bb.sdk.threads.output({ threadId, signal });
      if (!output) throw new Error("Empty responsibility review.");
      return output;
    } finally {
      stopWaiting.abort();
    }
  }

  async function run(entry: Entry, signal: AbortSignal) {
    const trigger = JSON.parse(entry.request) as Trigger;
    const data = { ...JSON.parse(entry.data) as Audit, phase: "running" as Audit["phase"], files: [] as FileResult[] };
    let projectId: string | null = null;
    publish(trigger.threadId, data, projectId);
    try {
      const wholeSession = trigger.messageId === SESSION_REVIEW_ID;
      const [thread, report, config, index, conversation] = await Promise.all([
        bb.sdk.threads.get({ threadId: trigger.threadId, signal }),
        wholeSession ? null : captured(trigger.threadId, trigger.messageId, signal),
        settings.get(),
        wholeSession ? session.index(trigger.threadId, signal).catch(() => null) : null,
        wholeSession ? session.conversation(trigger.threadId, signal).catch(() => ({ total: 0, omitted: 0, messages: [] })) : null,
      ]);
      projectId = thread.projectId;
      data.agent = thread.providerId;
      const rules = config.scopePrompt.trim().slice(0, 12_000);
      data.configured = Boolean(rules);
      const files = index?.files ?? report?.files ?? [];
      if (!files.length && !wholeSession) throw new Error("Saved changes unavailable.");
      data.partialInput = index?.partial ?? report?.partial ?? true;
      const environment = thread.environmentId
        ? await bb.sdk.environments.get({ environmentId: thread.environmentId, signal }).catch(() => null) : null;
      const hostId = environment?.hostId ?? (await bb.sdk.system.config({ signal })).primaryHostId;
      if (!hostId) throw new Error("Source host unavailable.");

      const analysisProject = (await bb.sdk.projects.list({ includePersonal: true, signal }))
        .find((project) => project.kind === "personal");
      if (!analysisProject) throw new Error("Personal project unavailable.");
      const analysisProjectId = analysisProject.id;

      async function analyze(prompt: string) {
        signal.throwIfAborted();
        const worker = await bb.sdk.threads.spawn({
          projectId: analysisProjectId,
          environment: { type: "host", hostId: hostId!, workspace: { type: "personal" } },
          ...(thread.archivedAt === null && thread.projectId === analysisProjectId ? { lifecycleOwnerThreadId: thread.id } : {}),
          title: wholeSession ? "Проверка зон по беседе" : "Проверка зон ответственности", visibility: "hidden",
          providerId: "codex", model: "gpt-6.2-sol", reasoningLevel: "low", permissionMode: "accept-edits",
          input: [{ type: "text", mentions: [], visibility: "agent-only", text: prompt }],
          pluginMetadata: { sourceThreadId: thread.id },
        });
        try {
          publish(thread.id, data, projectId, worker.id);
          return await readAnswer(worker.id, signal);
        } finally {
          await release(worker.id);
        }
      }

      if (!files.length) {
        const overview = conversation?.messages.length
          ? (await analyze(briefWithoutRecordedEdits(conversation, rules))).slice(0, 6000)
          : "Доступных сообщений и записанных правок пока нет.";
        if (!signal.aborted) publish(thread.id, { ...data, phase: "ready", overview }, projectId);
        return;
      }

      const earlier = new Map<string, { path: string; zone: string | null }>();
      for (const row of memory.all(projectId)) {
        for (const file of (JSON.parse(row.data) as Audit).files) {
          if (file.zone && !earlier.has(file.path)) earlier.set(file.path, { path: file.path, zone: file.zone });
        }
      }

      let failed = false;
      for (let i = 0; i < files.length; i += PER_BATCH) {
        signal.throwIfAborted();
        const changes: Change[] = index
          ? await Promise.all(index.files.slice(i, i + PER_BATCH).map((file) => session.details(trigger.threadId, file, index.source, signal)))
          : report!.files.slice(i, i + PER_BATCH);
        data.partialInput ||= changes.some((change) => change.recordedEdits?.incomplete === true);
        const missingHistory = changes.map(({ path }): HistoryFile => ({ path, commits: [], status: "unavailable" }));
        const history = environment?.path && environment.hostId ? await host.call("history", {
          workspace: environment.path, paths: changes.map(({ path }) => path),
        }, {
          hostId: environment.hostId, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        }).catch(() => missingHistory) : missingHistory;

        try {
          const answer = await analyze(buildPrompt({
            rules, trigger, changes, history, conversation, earlier: changes.flatMap(({ path }) => earlier.get(path) ?? []),
          }));
          const assignments = parseAnswer(answer, changes.length);
          data.files.push(...assignments.map(({ file, ...item }) => ({ ...item, path: changes[file - 1].path, history: history[file - 1] })));
        } catch (error) {
          if (signal.aborted) throw error;
          failed = true;
          bb.log.warn(`Проверка зон: ${String(error)}`);
          data.files.push(...changes.map(({ path }, index): FileResult => ({
            path, zone: null, verdict: "uncertain", rule: null,
            reason: "Модель не завершила проверку этого файла.", history: history[index],
          })));
        }
        if (!signal.aborted) publish(thread.id, data, projectId);
      }
      if (!signal.aborted) publish(thread.id, { ...data, phase: failed ? "partial" : "ready" }, projectId);
    } catch (error) {
      if (signal.aborted) return;
      bb.log.warn(`Проверка зон для ${trigger.threadId}: ${String(error)}`);
      publish(trigger.threadId, { ...data, phase: "failed" }, projectId);
    }
  }

  bb.rpc.register(api, {
    async scopeForSession(_input, { experimental_caller }) {
      if (experimental_caller.kind !== "plugin" || experimental_caller.pluginId !== "session-files") return { rules: "" };
      return { rules: (await settings.get()).scopePrompt.trim().slice(0, 12_000) };
    },
    enqueue: (input, { experimental_caller }) => {
      if (experimental_caller.kind !== "plugin" || experimental_caller.pluginId !== "task-changes") return { accepted: false };
      return queue(input);
    },
    recent: ({ threadId }) => recent.all(threadId).map(({ data }) => JSON.parse(data) as Audit),
    checkSession: ({ threadId }) => checkSession(threadId),
    async checkLatest({ threadId }) {
      return { accepted: (await checkSession(threadId)).state === "queued" };
    },
  });

  bb.background.service("responsibility-audits", {
    async start(signal) {
      for (const entry of interrupted.all()) {
        if (signal.aborted) return;
        if (entry.worker_id) await release(entry.worker_id);
        if (signal.aborted) return;
        publish(entry.thread_id, { ...JSON.parse(entry.data) as Audit, phase: "queued", files: [] }, null);
      }
      while (!signal.aborted) {
        const entry = next.get();
        if (entry) await run(entry, signal);
        else await delay(1800, undefined, { signal }).catch(() => {});
      }
    },
  });
}
