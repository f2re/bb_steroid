import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { api, hostApi, launch } from "./contract.ts";

export default function plugin(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract: hostApi });
  const starting = new Map<string, Promise<{ runId: string; status: string; reused?: boolean }>>();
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
  function start({ threadId, task, mode }: typeof launch._output, signal: AbortSignal) {
    const current = starting.get(threadId);
    if (current) return current.then((run) => ({ ...run, reused: true }));
    const job = (async () => {
      const { hostId, input } = await context(threadId, signal);
      const runs = await host.call("list", input, { hostId, signal });
      const running = runs.find((run) => ["queued", "running"].includes(run.status));
      if (running) return { runId: running.id, status: running.status, reused: true };
      const started = await host.call("start", { ...input, task, mode }, { hostId, signal });
      bb.rpc.experimental_invalidate([threadId]);
      return started;
    })().finally(() => { starting.delete(threadId); });
    starting.set(threadId, job);
    return job;
  }
  bb.rpc.register(api, {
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
  bb.cli.register({
    name: "engineering-team", summary: "Глобальный запуск инженерной команды BB", commands: [
      { name: "start", summary: "Начать работу с архитектором и приёмкой", usage: 'bb engineering-team start [--audit] "Задача"' },
      { name: "list", summary: "Показать запуски команды в текущем чате", usage: "bb engineering-team list" },
    ],
    async run(argv, ctx) {
      if (!ctx.threadId) throw new Error("Команда работает внутри чата BB с рабочей папкой.");
      const signal = ctx.signal ?? AbortSignal.timeout(30_000);
      if (argv[0] === "list" && argv.length === 1) {
        return { exitCode: 0, stdout: JSON.stringify(await list(ctx.threadId, signal)) + "\n" };
      }
      const audit = argv[1] === "--audit";
      if (argv[0] !== "start" || argv.length !== (audit ? 3 : 2)) {
        return { exitCode: 2, stderr: 'bb engineering-team start [--audit] "Задача" или bb engineering-team list\n' };
      }
      const request = launch.parse({ threadId: ctx.threadId, mode: audit ? "audit" : "implement", task: argv.at(-1) });
      const result = await start(request, signal);
      return { exitCode: 0, stdout: JSON.stringify({ ...result, previewDirective: `::workflow-preview{run="${result.runId}"}` }) + "\n" };
    },
  });
}
