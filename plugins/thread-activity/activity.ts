const minute = 60_000;
const hour = 60 * minute;
export const day = 24 * hour;
export const retention = 7 * day;

type Row = { kind: string; role?: string; initiator?: string | null; turnId?: string | null; createdAt: number };
export type Messages = { timestamps: number[]; replyAt: number; olderThan?: number };

export function summarizeMessages(rows: readonly Row[], completed: ReadonlySet<string>): Messages {
  const prompts: number[] = [];
  const answers = new Map<string, number>();
  for (const row of rows) {
    if (row.kind !== "conversation") continue;
    if (row.role === "user" && row.initiator === "user") prompts.push(row.createdAt);
    if (row.role === "assistant" && row.turnId && completed.has(row.turnId)) {
      answers.set(row.turnId, Math.max(answers.get(row.turnId) ?? 0, row.createdAt));
    }
  }
  const replies = [...answers.values()];
  const latestReply = Math.max(0, ...replies);
  return {
    timestamps: [...prompts, ...replies].sort((a, b) => b - a),
    replyAt: latestReply >= Math.max(0, ...prompts) ? latestReply : 0,
  };
}

export function activityIndicator(messages: Messages, now: number, idle: boolean) {
  const last = messages.timestamps[0] ?? 0;
  const age = Math.max(0, now - last);
  if (!last || age >= retention) return null;
  const count = messages.timestamps.filter(time => now - time < day).length;
  const level = age >= day ? 1 : Math.min(count, 4);
  const minutes = Math.floor(age / minute);
  const relative = age < minute ? "только что" : age < hour ? `${minutes} мин назад`
    : age < day ? `${Math.floor(age / hour)} ч назад` : `${Math.floor(age / day)} дн. назад`;
  const ready = idle && messages.replyAt > 0 && now - messages.replyAt < day;
  const truncated = messages.olderThan !== undefined && now - messages.olderThan < day;
  return { level, fresh: age < day, ready, label: `Сообщений за сутки: ${truncated ? "не менее " : ""}${count}. Последнее: ${relative}.` };
}
