import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { z } from "zod";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostApi, records } from "./contract.ts";
import { createWorkflowSource, workflowName } from "./workflow.ts";

const exec = promisify(execFile);
type Context = z.infer<typeof hostApi.list.input>;
const nativeRun = records.run.extend({ name: z.string(), originThreadId: z.string() });
const nativeCall = z.object({
  type: z.literal("call"), callIndex: z.number().int(), label: z.string().nullish(), phase: z.string().nullish(),
  status: z.string(), childThreadId: z.string().nullish(), resolvedModel: z.string().nullish(), result: records.result.nullable(),
});
const runLog = nativeRun.extend({
  type: z.literal("run"), args: z.object({ task: z.string(), mode: z.string() }), result: records.result.nullable(),
});
async function invoke(context: Context, args: string[], signal: AbortSignal) {
  const exe = process.env.BB_CLI || "bb";
  try {
    const { stdout } = await exec(exe, ["workflows", ...args, "--json"], {
      cwd: homedir(), signal, timeout: 25_000, maxBuffer: 2_000_000,
      env: { ...process.env, BB_THREAD_ID: context.threadId, BB_PROJECT_ID: context.projectId,
        BB_ENVIRONMENT_ID: context.environmentId, BB_SERVER_URL: context.serverUrl },
    });
    return stdout.trim();
  } catch (error) {
    signal.throwIfAborted();
    const payload = (error as { stdout?: string }).stdout;
    let message: string | undefined;
    try { message = JSON.parse(payload ?? "").error?.message?.slice(0, 240); } catch {}
    throw new Error(message ?? "Не удалось вызвать BB Workflows. Проверьте, что встроенный плагин Workflows включён.");
  }
}
async function get(context: Context, runId: string, signal: AbortSignal) {
  const payload = await invoke(context, ["history", runId, "--cursor", "0", "--limit", "12"], signal);
  const rows = payload.split("\n").map((line) => JSON.parse(line) as { type?: string });
  const run = runLog.parse(rows[0]);
  if (run.name !== workflowName || run.originThreadId !== context.threadId) throw new Error("Запуск не принадлежит этой переписке.");
  const calls = rows.filter(({ type }) => type === "call").map((row) => {
    const value = nativeCall.parse(row);
    return { index: value.callIndex, label: value.label ?? "Исполнитель", phase: value.phase ?? null,
      status: value.status, worker: value.childThreadId ?? null, model: value.resolvedModel ?? null, result: value.result };
  });
  return { run, task: run.args.task, mode: run.args.mode, calls, result: run.result };
}
export default experimental_defineHostEntry({
  contract: hostApi,
  handlers: {
    async list(context, { signal }) {
      const payload = await invoke(context, ["list", "--limit", "50"], signal);
      return z.array(nativeRun).parse(JSON.parse(payload))
        .filter((run) => run.name === workflowName && run.originThreadId === context.threadId);
    },
    async start(input, { signal }) {
      const { task, mode, models, inheritedRoles } = input;
      const source = createWorkflowSource(models, mode, inheritedRoles);
      const payload = await invoke(input, ["run", "--script", source, "--args", JSON.stringify({ task, mode })], signal);
      return records.started.parse(JSON.parse(payload));
    },
    detail: (input, { signal }) => get(input, input.runId, signal),
    async stop(input, { signal }) {
      await get(input, input.runId, signal);
      return z.object({ stopped: z.boolean() }).parse(JSON.parse(await invoke(input, ["stop", input.runId], signal)));
    },
  },
});
