import type { Detail } from "./contract.ts";
import type { Role } from "./models.ts";
export type { Role } from "./models.ts";

export const roles = [
  { id: "orchestrator", label: "Оркестратор", icon: "Workflow", job: "Уточняет цель и приоритет проверки." },
  { id: "architect", label: "Архитектор", icon: "FileText", job: "Определяет решение, границы и критерии приёмки." },
  { id: "programmer", label: "Программист", icon: "Code", job: "Меняет код и фиксирует результаты проверок." },
  { id: "auditor", label: "Аудитор", icon: "Search", job: "Проверяет код, подтверждения и выполнение критериев." },
] as const;
type Call = Detail["calls"][number];
export type RoleState = "idle" | "waiting" | "active" | "done" | "failed" | "skipped" | "stopped";
export const roleStateText: Record<RoleState, string> = {
  idle: "Ожидает этапа", waiting: "В очереди", active: "В работе",
  done: "Этап завершён", failed: "Ошибка", skipped: "Этап пропущен", stopped: "Остановлен",
};

const phaseRoles: Readonly<Record<string, Role>> = {
  Оркестрация: "orchestrator",
  Архитектура: "architect", Реализация: "programmer", Приёмка: "auditor",
  Исправление: "programmer", "Повторная приёмка": "auditor",
};
export const isRunning = (status?: string) => status === "running" || status === "queued";

function callState(call: Call): RoleState {
  switch (call.status) {
    case "running": return "active";
    case "queued": return "waiting";
    case "succeeded": return "done";
    case "failed": return "failed";
    case "cancelled":
    case "canceled": return "stopped";
    default: return "idle";
  }
}

export function teamProgress(detail?: Detail) {
  const calls = new Map<Role, Call>();
  for (const call of detail?.calls ?? []) {
    const role = call.phase ? phaseRoles[call.phase] : undefined;
    if (role && (calls.get(role)?.index ?? -1) < call.index) calls.set(role, call);
  }
  const running = isRunning(detail?.run.status);
  const phase = detail?.run.phase ?? null;
  const plannedRole = phase ? phaseRoles[phase] : undefined;
  const activeCall = running && plannedRole && calls.get(plannedRole)?.phase === phase ? calls.get(plannedRole) : undefined;
  const speaker: Role = activeCall?.status === "running" && plannedRole ? plannedRole : "orchestrator";
  const roleSteps = roles.map((role) => {
    const call = calls.get(role.id);
    let state: RoleState = call ? callState(call) : "idle";
    if (detail && !running && (state === "active" || state === "waiting")) {
      state = detail.run.status === "failed" ? "failed" : "stopped";
    }
    if (detail?.mode === "audit" && role.id === "programmer") state = "skipped";
    if (detail && role.id === "orchestrator" && !call) state = running ? "active"
      : detail.run.status === "failed" ? "failed"
        : ["cancelled", "canceled"].includes(detail.run.status) ? "stopped" : "done";
    return { ...role, call, state };
  });

  let caption = "Передайте текст из поля ввода инженерной команде.";
  if (running) {
    if (phase === "Оркестрация") caption = "Уточняю задачу";
    else if (speaker === "architect") caption = /(?:^|[^\p{L}])МРЛ(?:$|[^\p{L}])/iu.test(detail?.task ?? "")
      ? "Разбираюсь с МРЛ" : "Делегировано архитектору · Думаю над решением";
    else if (speaker === "programmer") caption = phase === "Исправление" ? "Исправляю замечания аудитора" : "План передан · Вношу правки";
    else if (speaker === "auditor") caption = phase === "Повторная приёмка" ? "Проверяю исправления"
      : detail?.mode === "audit" ? "Проверяю текущие изменения" : "Проверяю код агента";
    else if (activeCall?.status === "queued") {
      caption = `Делегировал: ${roles.find(({ id }) => id === plannedRole)?.label ?? "исполнитель"} в очереди`;
    }
    else if (phase === "Исправление") caption = "Возвращаю замечания программисту";
    else if (plannedRole && activeCall?.status !== "succeeded") {
      caption = plannedRole === "architect" ? "Делегирую задачу архитектору"
        : plannedRole === "programmer" ? "Передаю план программисту" : "Передаю работу аудитору";
    } else caption = phase ? "Сверяю результат этапа" : "Готовлю запуск команды";
  } else if (detail) {
    const verdict = detail.result?.verdict;
    caption = verdict === "accepted" ? "Работа принята"
      : verdict === "needs_changes" ? "Остались замечания"
        : verdict === "blocked" ? "Приёмка не подтверждена"
          : detail.run.status === "failed" ? "Запуск завершился с ошибкой"
            : roleSteps[0].state === "stopped" ? "Команда остановлена" : "Запуск завершён";
  }
  const hop: Role | undefined = detail?.mode === "audit" && plannedRole === "programmer" ? undefined : plannedRole;
  const compactCaption = !running ? caption
    : phase === "Исправление" ? "На доработку"
      : phase === "Повторная приёмка" ? "Перепроверяю"
        : speaker === "auditor" ? "Проверяю код"
          : speaker === "programmer" ? "Вношу правки"
            : speaker === "architect" && caption.startsWith("Делегировано") ? "Думаю"
              : caption.startsWith("Делег") ? "Делегирую" : caption;
  return { roleSteps, speaker, caption, compactCaption, hop, returning: running && phase === "Исправление", running };
}
