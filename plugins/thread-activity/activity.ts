const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
export const retention = 7 * day;

export function rankActivity(activity: Iterable<readonly [string, number]>, now: number) {
  const recent = [...activity]
    .filter(([, time]) => Number.isFinite(time) && time > 0 && now - time < retention)
    .sort(([left, a], [right, b]) => b - a || left.localeCompare(right));
  return new Map(recent.map(([id, time], rank) => {
    const age = Math.max(0, now - time);
    const freshness = age < 15 * minute ? 4 : age < 2 * hour ? 3 : age < day ? 2 : 1;
    const prominence = rank === 0 ? 4 : rank < 3 ? 3 : rank < 7 ? 2 : 1;
    const level = Math.min(freshness, prominence);
    const minutes = Math.floor(age / minute);
    const relative = age < minute ? "только что" : age < hour ? `${minutes} мин назад`
      : age < day ? `${Math.floor(age / hour)} ч назад` : `${Math.floor(age / day)} дн. назад`;
    const label = `Активность: ${relative}${rank === 0 ? " · самый недавний чат" : ""}`;
    return [id, { level, label }] as const;
  }));
}
