import { createHash } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { z } from "zod";
import { quick, type Explanation } from "./quick-contract.ts";
import { buildFileExplanationPrompt, rankRelatedFiles } from "./explain-prompt.ts";
import type { Change, SessionIndex } from "./contract.ts";

const JOB_PREFIX = "explain:";
const MAX_ANSWER = 6000;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
type Request = z.infer<(typeof quick)["requestExplanation"]["input"]>;
type Job = { signature: string; workerId: string; model: string };
type History = (threadId: string, path: string, signal: AbortSignal) => Promise<{ changes: Change[]; partial: boolean }>;

export function registerQuickExplanations(bb: BbPluginApi, dependencies: {
  getFile: History;
  getIndex(threadId: string, signal: AbortSignal): Promise<SessionIndex>;
}) {
  const pending = new Map<string, Promise<Explanation>>();
  const keyFor = (threadId: string, path: string) => JOB_PREFIX + threadId + ":" + digest(path);

  async function state(job: Job, signal: AbortSignal): Promise<Explanation> {
    const base = { workerId: job.workerId, model: job.model };
    try {
      const worker = await bb.sdk.threads.get({ threadId: job.workerId, signal });
      if (worker.status === "idle") {
        const { output } = await bb.sdk.threads.output({ threadId: worker.id, signal });
        const markdown = output?.trim().slice(0, MAX_ANSWER) || null;
        return { ...base, phase: markdown ? "ready" : "failed", markdown };
      }
      return {
        ...base, phase: worker.status === "error" || worker.status === "stopping" ? "failed" : "waiting",
        markdown: null,
      };
    } catch (error) {
      if (signal.aborted) throw error;
      return { ...base, phase: "failed", markdown: null };
    }
  }

  async function contextMessages(threadId: string, filePath: string, signal: AbortSignal) {
    const { rows } = await bb.sdk.threads.timeline({ threadId, segmentLimit: "10", signal });
    const messages = rows.flatMap((row) => row.kind === "turn" && row.children ? row.children : [row])
      .flatMap((row) => row.kind === "conversation" && row.text
        ? [{ role: row.role, text: row.text.slice(0, 1800) }] : []);
    const fileName = filePath.split("/").at(-1)!.toLowerCase();
    const mentionsFile = messages.filter(({ text }) => text.toLowerCase().includes(fileName));
    const selected = new Set([...messages.slice(-4), ...mentionsFile.slice(-2)]);
    return messages.filter((message) => selected.has(message));
  }

  async function request(input: Request, key: string, signal: AbortSignal): Promise<Explanation> {
    const { threadId, path, providerId, model, reasoningLevel, serviceTier, context } = input;
    const { getFile, getIndex } = dependencies;
    const thread = await bb.sdk.threads.get({ threadId, signal });
    if (!thread.environmentId || thread.visibility !== "visible") throw new Error("Рабочая папка недоступна.");
    const [environment, history, index, messages] = await Promise.all([
      bb.sdk.environments.get({ environmentId: thread.environmentId, signal }),
      getFile(threadId, path, signal),
      getIndex(threadId, signal),
      contextMessages(threadId, path, signal).catch(() => []),
    ]);
    if (!environment.hostId || !history.changes.length) throw new Error("Нет сохранённых правок этого файла.");

    const related = rankRelatedFiles(path, index.files).slice(0, 22);
    const neighborHistory = await Promise.all(related.slice(0, 4).map(async ({ path }) => {
      const history = await getFile(threadId, path, signal).catch(() => null);
      return { path, changes: history?.changes };
    }));
    const prompt = buildFileExplanationPrompt({
      path, changes: history.changes, messages, context, partial: history.partial || index.partial,
      relatedFiles: [...neighborHistory, ...related.slice(4).map(({ path }) => ({ path }))],
    });
    signal.throwIfAborted();

    const signature = digest(JSON.stringify({ prompt, providerId, model, reasoningLevel, serviceTier }));
    const previous = await bb.storage.kv.get<Job>(key);
    if (previous?.signature === signature) {
      const result = await state(previous, signal);
      if (result.phase !== "failed") return result;
    }

    const worker = await bb.sdk.threads.spawn({
      projectId: thread.projectId,
      environment: { type: "host", hostId: environment.hostId, workspace: { type: "personal" } },
      title: "Объяснение правок",
      lifecycleOwnerThreadId: thread.id,
      visibility: "hidden",
      providerId, model,
      ...(reasoningLevel ? { reasoningLevel } : {}),
      ...(serviceTier ? { serviceTier } : {}),
      permissionMode: "accept-edits",
      pluginMetadata: { sourceThreadId: threadId },
      input: [
        { type: "text", mentions: [], visibility: "agent-only", text: prompt },
        { type: "text", mentions: [], text: "Explain the selected file's role in this change. Answer in Russian." },
      ],
    });
    const job = { signature, workerId: worker.id, model };
    await bb.storage.kv.set(key, job);
    return { workerId: job.workerId, model, phase: "waiting", markdown: null };
  }

  bb.rpc.register(quick, {
    requestExplanation(input, { experimental_signal: signal }) {
      const key = keyFor(input.threadId, input.path);
      const existing = pending.get(key);
      if (existing) return existing;
      const work: Promise<Explanation> = request(input, key, signal).finally(() => { pending.delete(key); });
      pending.set(key, work);
      return work;
    },
    async explanation(input, { experimental_signal: signal }): Promise<Explanation> {
      const job = await bb.storage.kv.get<Job>(keyFor(input.threadId, input.path));
      if (!job || job.workerId !== input.workerId) {
        return { workerId: input.workerId, model: "", phase: "failed", markdown: null };
      }
      return state(job, signal);
    },
  });

  bb.events.on("thread.deleted", async ({ thread }) => {
    if (thread.visibility === "visible") {
      for (const key of await bb.storage.kv.list(JOB_PREFIX + thread.id + ":")) await bb.storage.kv.delete(key);
    }
  });
}
