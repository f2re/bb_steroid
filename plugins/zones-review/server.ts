import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { api, capturedReport, historyContract, type Audit, type FileResult, type HistoryFile, type Trigger } from "./contract.ts";
import { buildPrompt, parseAnswer } from "./prompt.ts";

const PER_BATCH = 16;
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
  const host = bb.hosts.experimental_client({ contract: historyContract });
  const next = db.prepare<[], Entry>("SELECT * FROM audits WHERE phase = 'queued' ORDER BY happened_at LIMIT 1");
  const interrupted = db.prepare<[], Entry>("SELECT * FROM audits WHERE phase = 'running'");
  const save = db.prepare("UPDATE audits SET phase=?, data=?, project_id=?, worker_id=? WHERE thread_id=? AND message_id=?");
  const enqueue = db.prepare(`INSERT INTO audits (thread_id,message_id,happened_at,phase,request,data)
    VALUES (?,?,?,'queued',?,?) ON CONFLICT (thread_id,message_id) DO NOTHING`);
  const retry = db.prepare(`UPDATE audits SET phase='queued',request=?,data=?,worker_id=NULL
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
      agent: null, configured: Boolean(scopePrompt.trim()), files: [], partialInput: false,
    };
    const evidence = JSON.stringify(trigger);
    const payload = JSON.stringify(data);
    const accepted = enqueue.run(trigger.threadId, trigger.messageId, trigger.happenedAt, evidence, payload).changes > 0 ||
      (manual && retry.run(evidence, payload, trigger.threadId, trigger.messageId).changes > 0);
    if (accepted) bb.rpc.experimental_invalidate([trigger.threadId]);
    return { accepted };
  }

  async function captured(threadId: string, messageId: string, signal: AbortSignal) {
    return bb.sdk.plugins.callRpc({
      pluginId: "task-changes", method: "report", input: { threadId, messageId }, outputSchema: capturedReport, signal,
    });
  }

  async function checkLatest(threadId: string, signal: AbortSignal) {
    const { rows } = await bb.sdk.threads.timeline({ threadId, segmentLimit: "12", signal });
    const timeline = rows.flatMap((row) => row.kind === "turn" && row.children ? row.children : [row]);
    const assistants = timeline.filter((row) => row.kind === "conversation" && row.role === "assistant").slice(-8).reverse();
    for (const row of assistants) {
      if (row.kind !== "conversation") continue;
      const report = await captured(threadId, row.id, signal);
      if (!report?.files.length) continue;
      const user = timeline.findLast((item) => item.kind === "conversation" && item.role === "user" &&
        item.sourceSeqEnd < row.sourceSeqStart);
      return queue({
        threadId, messageId: row.id, happenedAt: row.createdAt,
        request: user?.kind === "conversation" ? user.text.slice(0, 4000) : "",
        answer: row.text.slice(0, 4000),
      }, true);
    }
    return { accepted: false };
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
      const [thread, report, config] = await Promise.all([
        bb.sdk.threads.get({ threadId: trigger.threadId, signal }),
        captured(trigger.threadId, trigger.messageId, signal),
        settings.get(),
      ]);
      projectId = thread.projectId;
      data.agent = thread.providerId;
      const rules = config.scopePrompt.trim().slice(0, 12_000);
      data.configured = Boolean(rules);
      if (!thread.environmentId || !report?.files.length) throw new Error("Saved changes unavailable.");
      data.partialInput = report.partial;
      const environment = await bb.sdk.environments.get({ environmentId: thread.environmentId, signal });
      if (!environment.hostId) throw new Error("Source host unavailable.");

      const earlier = new Map<string, { path: string; zone: string | null }>();
      for (const row of memory.all(projectId)) {
        for (const file of (JSON.parse(row.data) as Audit).files) {
          if (file.zone && !earlier.has(file.path)) earlier.set(file.path, { path: file.path, zone: file.zone });
        }
      }

      let failed = false;
      for (let i = 0; i < report.files.length; i += PER_BATCH) {
        signal.throwIfAborted();
        const changes = report.files.slice(i, i + PER_BATCH);
        const missingHistory = changes.map(({ path }): HistoryFile => ({ path, commits: [], status: "unavailable" }));
        const history = environment.path ? await host.call("history", {
          workspace: environment.path, paths: changes.map(({ path }) => path),
        }, {
          hostId: environment.hostId, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        }).catch(() => missingHistory) : missingHistory;

        let workerId: string | undefined;
        try {
          const worker = await bb.sdk.threads.spawn({
            projectId: thread.projectId,
            environment: { type: "host", hostId: environment.hostId, workspace: { type: "personal" } },
            ...(thread.archivedAt === null ? { lifecycleOwnerThreadId: thread.id } : {}),
            title: "Проверка зон ответственности", visibility: "hidden",
            providerId: "codex", model: "gpt-6.2-sol", reasoningLevel: "low", permissionMode: "accept-edits",
            input: [{
              type: "text", mentions: [], visibility: "agent-only",
              text: buildPrompt({ rules, trigger, changes, history, earlier: changes.flatMap(({ path }) => earlier.get(path) ?? []) }),
            }],
            pluginMetadata: { sourceThreadId: thread.id },
          });
          workerId = worker.id;
          publish(thread.id, data, projectId, workerId);
          const assignments = parseAnswer(await readAnswer(workerId, signal), changes.length);
          data.files.push(...assignments.map(({ file, ...item }) => ({ ...item, path: changes[file - 1].path, history: history[file - 1] })));
        } catch (error) {
          if (signal.aborted) throw error;
          failed = true;
          bb.log.warn(`Проверка зон: ${String(error)}`);
          data.files.push(...changes.map(({ path }, index): FileResult => ({
            path, zone: null, verdict: "uncertain", rule: null,
            reason: "Модель не завершила проверку этого файла.", history: history[index],
          })));
        } finally {
          if (workerId) await release(workerId);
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
    checkLatest: ({ threadId }, { experimental_signal: signal }) => checkLatest(threadId, signal),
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
