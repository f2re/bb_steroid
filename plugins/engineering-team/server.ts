import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { api, hostApi, launch } from "./contract.ts";
import { z } from "zod";
import { defaultModels, incompatibleRoles, readRoleModels, roleLabels } from "./models.ts";

export default function plugin(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract: hostApi });
  const settings = bb.settings.define({
    roleModels: {
      type: "string", label: "Модели ролей · JSON",
      description: "Для визуального выбора откройте «Модели команды». Здесь хранится переносимая конфигурация.",
      experimental_multiline: true, default: JSON.stringify(defaultModels, null, 2),
      experimental_schema: z.string().max(3000).refine((value) => {
        try { return !!readRoleModels(value); } catch { return false; }
      }, "Укажите провайдера, модель и глубину для каждой из четырёх ролей."),
    },
  });
  settings.onChange(() => bb.rpc.experimental_invalidate(["role-models"]));
  const models = async () => readRoleModels((await settings.get()).roleModels);
  const starting = new Map<string, Promise<typeof api.start.output._output>>();
  async function context(threadId: string, signal: AbortSignal) {
    const [thread, server] = await Promise.all([bb.sdk.threads.get({ threadId, signal }), bb.sdk.system.config({ signal })]);
    if (!thread.environmentId || thread.visibility !== "visible" || !server.primaryHostId) {
      throw new Error("Откройте видимый чат с рабочей папкой.");
    }
    return { hostId: server.primaryHostId, input: {
      threadId, projectId: thread.projectId, environmentId: thread.environmentId, serverUrl: server.serverUrl,
    } };
  }
  async function list(threadId: string, signal: AbortSignal) {
    const { hostId, input } = await context(threadId, signal);
    return host.call("list", input, { hostId, signal });
  }
  function start({ threadId, task, mode, useChatModel }: typeof launch._output, signal: AbortSignal) {
    const current = starting.get(threadId);
    if (current) return current.then((result) => "runId" in result ? { ...result, reused: true } : result);
    const job = (async () => {
      const { hostId, input } = await context(threadId, signal);
      const runs = await host.call("list", input, { hostId, signal });
      const running = runs.find((run) => ["queued", "running"].includes(run.status));
      if (running) return { runId: running.id, status: running.status, reused: true };
      const [selected, execution, providers] = await Promise.all([
        models(), bb.sdk.threads.defaultExecutionOptions({ threadId, signal }),
        bb.sdk.providers.list({ environmentId: input.environmentId, signal }),
      ]);
      if (!execution) throw new Error("BB ещё не определил параметры запуска этого чата.");
      const modes = new Map(providers.map(provider => [provider.id, provider.capabilities.permissionModes]));
      const roles = incompatibleRoles(selected, mode, execution.permissionMode, modes);
      if (roles.length && !useChatModel) return {
        conflict: "permission-mode" as const, permissionMode: execution.permissionMode, chatModel: execution.model, roles,
      };
      const started = await host.call("start", { ...input, task, mode, models: selected, inheritedRoles: roles }, { hostId, signal });
      bb.rpc.experimental_invalidate([threadId]);
      return started;
    })().finally(() => { starting.delete(threadId); });
    starting.set(threadId, job);
    return job;
  }
  bb.rpc.register(api, {
    models,
    async saveModels(next) {
      await settings.experimental_set({ roleModels: JSON.stringify(next, null, 2) });
      return next;
    },
    list: ({ threadId }, { experimental_signal: signal }) => list(threadId, signal),
    start: (input, { experimental_signal: signal }) => start(input, signal),
    async detail({ threadId, runId }, { experimental_signal: signal }) {
      const ctx = await context(threadId, signal);
      return host.call("detail", { ...ctx.input, runId }, { hostId: ctx.hostId, signal });
    },
    async stop({ threadId, runId }, { experimental_signal: signal }) {
      const ctx = await context(threadId, signal);
      const result = await host.call("stop", { ...ctx.input, runId }, { hostId: ctx.hostId, signal });
      bb.rpc.experimental_invalidate([threadId]);
      return result;
    },
  });
  const usage = 'bb engineering-team start [--audit] [--use-chat-model] "Задача"';
  bb.cli.register({
    name: "engineering-team", summary: "Глобальный запуск инженерной команды BB", commands: [
      { name: "start", summary: "Начать работу с архитектором и приёмкой", usage },
      { name: "list", summary: "Показать запуски команды в текущем чате", usage: "bb engineering-team list" },
    ],
    async run(argv, ctx) {
      if (!ctx.threadId) throw new Error("Команда работает внутри чата BB с рабочей папкой.");
      const signal = ctx.signal ?? AbortSignal.timeout(30_000);
      if (argv[0] === "list" && argv.length === 1) {
        return { exitCode: 0, stdout: JSON.stringify(await list(ctx.threadId, signal)) + "\n" };
      }
      const flags = argv.slice(1, -1);
      if (argv[0] !== "start" || argv.length < 2 || flags.some(flag => flag !== "--audit" && flag !== "--use-chat-model") ||
        new Set(flags).size !== flags.length) {
        return { exitCode: 2, stderr: usage + "\n" };
      }
      const request = launch.parse({ threadId: ctx.threadId, mode: flags.includes("--audit") ? "audit" : "implement",
        task: argv.at(-1), useChatModel: flags.includes("--use-chat-model") });
      const result = await start(request, signal);
      if ("conflict" in result) return { exitCode: 2, stderr: `Режим «${result.permissionMode}» не поддерживают выбранные модели ролей: ${result.roles.map(role => roleLabels[role]).join(", ")}. Для этого запуска можно использовать модель чата ${result.chatModel} с --use-chat-model.\n` };
      return { exitCode: 0, stdout: JSON.stringify({ ...result, previewDirective: `::workflow-preview{run="${result.runId}"}` }) + "\n" };
    },
  });
}
