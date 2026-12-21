import type { Provider, ProviderQuota, QuotaWindow, ResourceUsage } from "./contract.ts";

export function normalizeQuota(provider: Provider, agentId: string, result: ResourceUsage): ProviderQuota {
  const { usage, observedAt } = result;
  const windows = usage.status === "ok" ? (usage.windows ?? []).map(({ usedPercent, ...window }) => ({
    ...window, remaining: Math.max(0, 100 - usedPercent),
  })) : [];
  const status = usage.status === "ok" ? (windows.length ? "ready" : "no_limits")
    : usage.status === "not_installed" ? "unavailable" : usage.status;
  return { id: provider.id, agentId, status, observedAt, windows };
}

export function lowestRemaining(windows: QuotaWindow[]): number | null {
  return windows.length ? Math.min(...windows.map(({ remaining }) => remaining)) : null;
}

export function ringSummary(providerId: Provider["id"], windows: QuotaWindow[]) {
  const gemini = providerId === "antigravity"
    ? windows.filter(window => /\bgemini\b/i.test(`${window.label} ${window.model ?? ""}`))
    : [];
  const fiveHour = gemini.filter(window => window.kind === "five-hour");
  if (fiveHour.length) {
    return { remaining: lowestRemaining(fiveHour), pool: "Gemini · 5 часов" };
  }
  return {
    remaining: lowestRemaining(gemini.length ? gemini : windows),
    pool: gemini.length ? "Gemini" : null,
  };
}

export function formatPercent(remaining: number): string {
  if (remaining > 0 && remaining < 1) return "<1%";
  return `${Math.floor(remaining)}%`;
}
