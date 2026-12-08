import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  definePluginApp, experimental_ProviderIcon as ProviderIcon,
  experimental_useProviders, experimental_useRpcQuery, useBbContext,
} from "@get-bb/plugin-sdk/app";
import { contract, providers, type Provider, type ProviderQuota, type QuotaWindow } from "./contract.ts";
import { formatPercent, ringSummary } from "./quotas.ts";
import { mountRail, railTarget, watchRailTarget } from "./rail.ts";
import "./app.css";

const statuses = {
  unavailable: "Лимиты недоступны на этой машине.",
  unauthenticated: "Войдите в учётную запись провайдера.",
  expired: "Срок входа истёк. Войдите снова.",
  no_limits: "Провайдер не сообщил лимиты.",
  error: "Не удалось получить лимиты.",
  api_ready: "Подключено через API. Лимиты подписки не применяются.",
  api_unverified: "API настроен. Шлюз не подтвердил доступ через список моделей.",
  api_rejected: "Шлюз API отклонил учётные данные Claude.",
  api_unreachable: "Не удалось связаться со шлюзом API Claude.",
};
const periods = { "five-hour": "5 часов", daily: "День", weekly: "Неделя" };
const dateTime = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function resetText(value: string | null): string | null {
  const time = value ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) return null;
  return time < Date.now() ? "Время сброса прошло, ждём обновления"
    : "Сброс " + dateTime.format(time);
}

function WindowDetail({ window }: { window: QuotaWindow }) {
  const title = window.kind === "custom" ? window.label : periods[window.kind];
  const reset = resetText(window.resetsAt);
  const tone = window.remaining <= 15 ? "low" : window.remaining <= 40 ? "medium" : "high";
  return (
    <li className="provider-rings-window" data-tone={tone}>
      <span>{title}{window.model && window.model !== title ? " · " + window.model : ""}</span>
      <strong>{formatPercent(window.remaining)}</strong>
      <progress value={window.remaining} max={100} aria-label={title + ", остаток"} />
      {reset && <small>{reset}</small>}
    </li>
  );
}

function Ring({ provider, quota, hostName, loading }: {
  provider: Provider; quota: ProviderQuota | undefined; hostName: string | null; loading: boolean;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const directory = experimental_useProviders();
  const agentId = quota?.agentId ?? provider.sources[0][1];
  const logo = directory.providers.find((agent) => agent.id === agentId) ??
    directory.providers.find((agent) => provider.sources.some(([, id]) => agent.id === id)) ?? { id: agentId };
  const { remaining, pool } = ringSummary(provider.id, quota?.windows ?? []);
  const stale = !!quota?.observedAt && Date.now() - quota.observedAt > 10 * 60_000;
  const status = quota?.status ?? (loading ? null : "error");
  const description = remaining !== null
    ? `${pool ? pool + " · " : ""}Осталось ${formatPercent(remaining)}${stale ? ", данные устарели" : ""}`
    : status && status !== "ready" ? statuses[status] : "Получаем лимиты…";
  const tone = status === "api_ready" ? "high" : status === "api_rejected" ? "low"
    : remaining === null || stale ? "unknown" : remaining <= 15 ? "low" : remaining <= 40 ? "medium" : "high";

  useEffect(() => {
    function position() {
      const anchor = button.current?.getBoundingClientRect();
      const panel = popup.current;
      if (!anchor || !panel) return;
      const maxWidth = Math.min(236, window.innerWidth - 16);
      panel.style.left = `${Math.max(8, Math.min(anchor.right + 9, window.innerWidth - maxWidth - 8))}px`;
      panel.style.top = `${Math.max(8, Math.min(anchor.top, window.innerHeight - panel.offsetHeight - 8))}px`;
    }
    const panel = popup.current;
    if (!panel) return;
    const observer = new ResizeObserver(position);
    observer.observe(panel);
    panel.addEventListener("toggle", position);
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      panel.removeEventListener("toggle", position);
      window.removeEventListener("resize", position);
    };
  }, []);

  return (
    <>
      <button ref={button} type="button" className="provider-rings-button" data-tone={tone}
        aria-label={`${provider.name}, ${description}`} title={`${provider.name} · ${description}`} popoverTarget={id}>
        <svg viewBox="0 0 28 28" aria-hidden="true" className="provider-rings-dial">
          <circle className="provider-rings-track" cx="14" cy="14" r="11.3" />
          {remaining !== null && remaining > 0 && (
            <circle className="provider-rings-arc" cx="14" cy="14" r="11.3" pathLength="100"
              strokeDasharray={`${remaining} 100`} transform="rotate(-90 14 14)" />
          )}
        </svg>
        <ProviderIcon providerKind="agent" provider={logo} fallback={provider.id === "claude" ? "Asterisk" : "Code"}
          className="provider-rings-logo" aria-hidden="true" />
      </button>
      <div ref={popup} id={id} popover="auto" className="provider-rings-popup" role="region" aria-label={`Лимиты ${provider.name}`}>
        <header>
          <strong>{provider.name}</strong>
          {hostName && <small>{hostName}</small>}
        </header>
        {remaining === null
          ? <p>{description}</p>
          : <>
            {pool && <p>Кольцо · {pool} {formatPercent(remaining)}</p>}
            {stale && <p>Данные устарели.</p>}
            <ul>{quota?.windows.map((window) => <WindowDetail key={window.id} window={window} />)}</ul>
          </>}
      </div>
    </>
  );
}

function Indicators() {
  const { threadId } = useBbContext();
  const { data, isLoading, error, refetch } = experimental_useRpcQuery({
    contract, method: "quotas", input: { threadId },
  });

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void refetch().catch(() => {});
    };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refetch]);

  return (
    <div className="provider-rings" role="group" aria-label="Остатки лимитов">
      {providers.map((provider) => (
        <Ring key={provider.id} provider={provider} quota={error ? undefined : data?.providers.find(({ id }) => id === provider.id)}
          hostName={data?.hostName ?? null} loading={isLoading} />
      ))}
    </div>
  );
}

function RailOverlay() {
  const root = useSyncExternalStore(watchRailTarget, railTarget, () => null);
  return root ? createPortal(<Indicators />, root) : null;
}

export default definePluginApp((app) => {
  app.contentScripts.register({ id: "provider-rail", mount: mountRail });
  app.slots.experimental_appOverlay({ id: "provider-rings", component: RailOverlay });
});
