import { useEffect, useRef, useState } from "react";
import { definePluginApp, experimental_useRpcQuery, experimental_useSidebarThreads } from "@get-bb/plugin-sdk/app";
import { activityIndicator, retention } from "./activity.ts";
import { api } from "./contract.ts";
import "./app.css";

const rowLink = "a[data-sidebar-thread-id]";
const trailing = "[data-sidebar-thread-trailing]";
type Activity = Map<string, NonNullable<ReturnType<typeof activityIndicator>>>;

function decorate(getActivity: () => Activity) {
  const rows = new Map<HTMLAnchorElement, { badge: HTMLElement; dots: HTMLElement; ready: HTMLElement; title?: string }>();
  let frame = 0;
  function remove(link: HTMLAnchorElement) {
    const item = rows.get(link);
    if (!item) return;
    item.badge.remove();
    if (link.getAttribute("title") === item.title) link.removeAttribute("title");
    rows.delete(link);
  }
  function paint() {
    frame = 0;
    const activity = getActivity();
    const seen = new Set<HTMLAnchorElement>();
    for (const link of document.querySelectorAll<HTMLAnchorElement>(rowLink)) {
      const value = activity.get(link.dataset.sidebarThreadId ?? "");
      const target = link.closest("[data-sidebar-rename-row]")?.querySelector(trailing);
      if (!value || !target) continue;
      seen.add(link);
      let item = rows.get(link);
      if (!item || item.badge.parentElement !== target) {
        remove(link);
        const badge = document.createElement("span");
        badge.className = "bb-thread-activity";
        const dots = document.createElement("span");
        dots.className = "bb-thread-activity-count";
        dots.setAttribute("aria-hidden", "true");
        const ready = document.createElement("span");
        ready.className = "bb-thread-activity-ready";
        ready.setAttribute("aria-hidden", "true");
        badge.setAttribute("role", "img");
        for (let index = 1; index <= 4; index++) {
          const dot = document.createElement("i");
          dot.setAttribute("aria-hidden", "true");
          dots.append(dot);
        }
        badge.append(dots, ready);
        target.prepend(badge);
        item = { badge, dots, ready };
        rows.set(link, item);
      }
      item.dots.dataset.level = String(value.level);
      item.dots.dataset.fresh = String(value.fresh);
      item.ready.hidden = !value.ready;
      const label = value.ready ? `${value.label} Ответ готов.` : value.label;
      if (item.badge.getAttribute("aria-label") !== label) item.badge.setAttribute("aria-label", label);
      const title = link.getAttribute("title");
      if (title !== label && (!title || title === item.title)) {
        link.setAttribute("title", label);
        item.title = label;
      }
    }
    for (const link of rows.keys()) if (!seen.has(link)) remove(link);
  }
  function refresh() {
    if (!frame) frame = requestAnimationFrame(paint);
  }
  const observer = new MutationObserver((records) => {
    if (records.some(record => record.type === "attributes" ||
      [...record.addedNodes, ...record.removedNodes].some(node =>
        node instanceof Element && (node.matches(`${rowLink}, ${trailing}`) || !!node.querySelector(`${rowLink}, ${trailing}`))))) refresh();
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-sidebar-thread-id"] });
  refresh();
  return { refresh, dispose() {
    observer.disconnect();
    cancelAnimationFrame(frame);
    for (const link of rows.keys()) remove(link);
  } };
}

function ThreadActivity() {
  const { threads } = experimental_useSidebarThreads();
  const [now, setNow] = useState(Date.now);
  const candidates = threads.filter(thread => !thread.isHidden && !thread.isArchived &&
    now - (thread.experimental_statusChangedAt || thread.updatedAt) < retention);
  const ids = candidates.map(thread => thread.id).sort().slice(0, 150);
  const { data } = experimental_useRpcQuery({ contract: api, method: "activity", input: { ids }, enabled: ids.length > 0 });
  const activity = useRef<Activity>(new Map());
  const decoration = useRef<ReturnType<typeof decorate> | null>(null);

  useEffect(() => {
    try { localStorage.removeItem("bb-thread-activity:recent-visits-v1"); } catch { /* Optional cleanup. */ }
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    decoration.current = decorate(() => activity.current);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      decoration.current?.dispose();
      decoration.current = null;
    };
  }, []);

  useEffect(() => {
    const measured: Activity = new Map();
    for (const thread of threads) {
      const messages = data?.[thread.id];
      if (!messages || thread.isArchived || thread.isHidden) continue;
      const indicator = activityIndicator(messages, now, thread.status === "idle");
      if (indicator) measured.set(thread.id, indicator);
    }
    activity.current = measured;
    decoration.current?.refresh();
  }, [threads, data, now]);
  return null;
}

export default definePluginApp(app => {
  app.slots.experimental_appOverlay({ id: "thread-activity", component: ThreadActivity });
});
