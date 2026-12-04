import { targetKey, type Entry, type SavedItem, type Target } from "./contract.ts";

export const stateLabels: Record<string, string> = {
  opened: "Открыт", closed: "Закрыт", merged: "Слит", draft: "Черновик", conflict: "Конфликт",
  discussion: "Есть замечания", locked: "Заблокирован", failed: "Проверки упали", success: "Проверки прошли",
  running: "Проверки идут", pending: "В очереди", canceled: "Отменён", skipped: "Пропущен",
};

export const threadStatus: Record<string, string> = {
  active: "Работает", starting: "Запускается", idle: "Готово", error: "Ошибка", pending: "Ожидает", stopping: "Останавливается",
};

export const refOf = (item: Target) => (item.kind === "mr" ? "!" : "#") + item.iid;
const activeStates = new Set(["opened", "draft", "conflict", "discussion", "locked"]);
const myWork = new Set(["Создано мной", "Мой МР", "Назначено мне"]);
const directQuestions = new Set(["Упомянули меня", "Обратились ко мне", "Запросили проверку", "Нужно согласование", "Получены замечания", "Я проверяющий"]);

export function isCurrentWork(item: Entry) {
  return activeStates.has(item.state) && item.reasons.some((reason) =>
    myWork.has(reason) || (item.pending && directQuestions.has(reason)));
}

export function workTone(item: SavedItem & { pending?: boolean }) {
  if (item.state === "conflict" || item.state === "discussion") return "danger";
  if (item.pending) return "attention";
  if (item.state === "merged") return "done";
  if (item.state === "opened") return "open";
  return "quiet";
}

export function orderedWork(entries: readonly Entry[], links: readonly SavedItem[]) {
  const linked = new Set(links.map(targetKey));
  const rank = (item: Entry) => {
    const tone = workTone(item);
    return tone === "danger" ? 2 : tone === "attention" ? 1 : 0;
  };
  return entries.filter(isCurrentWork).sort((a, b) =>
    Number(linked.has(targetKey(b))) - Number(linked.has(targetKey(a))) ||
    rank(b) - rank(a) || b.updatedAt.localeCompare(a.updatedAt));
}
