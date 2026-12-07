import { useEffect, useRef, useState } from "react";
import { definePluginApp, experimental_useSidebarThreads, useBbContext, useSidebarSplitLayout } from "@get-bb/plugin-sdk/app";
import { rankActivity, retention } from "./activity.ts";
import "./app.css";

const storageKey = "bb-thread-activity:recent-visits-v1";
const rowLink = "a[data-sidebar-thread-id]";
const trailing = "[data-sidebar-thread-trailing]";
type Activity = ReturnType<typeof rankActivity>;

function readVisits(): Record<string, number> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).filter(([id, time]) =>
        /^thr_[\w-]+$/.test(id) && typeof time === "number" && Number.isFinite(time)));
    }
  } catch { /* Browser storage may be unavailable. */ }
  return {};
}

function retainVisits(visits: Record<string, number>, now: number): Record<string, number> {
  return Object.fromEntries(Object.entries(visits).filter(([, time]) => now - time < retention)
    .sort(([, a], [, b]) => b - a).slice(0, 250));
}

function decorate(getActivity: () => Activity) {
  const rows = new Map<HTMLAnchorElement, { badge: HTMLElement; title?: string }>();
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
        badge.setAttribute("role", "img");
        for (let index = 1; index <= 4; index++) {
          const dot = document.createElement("i");
          dot.setAttribute("aria-hidden", "true");
          badge.append(dot);
        }
        target.prepend(badge);
        item = { badge };
        rows.set(link, item);
      }
      if (item.badge.dataset.level !== String(value.level)) item.badge.dataset.level = String(value.level);
      if (item.badge.getAttribute("aria-label") !== value.label) item.badge.setAttribute("aria-label", value.label);
      const title = link.getAttribute("title");
      if (title !== value.label && (!title || title === item.title)) {
        link.setAttribute("title", value.label);
        item.title = value.label;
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
  const { threadId } = useBbContext();
  const split = useSidebarSplitLayout();
  const focused = split?.panes.find(pane => pane.isFocused);
  const activeId = focused ? focused.threadId : threadId;
  const [visits, setVisits] = useState(readVisits);
  const [now, setNow] = useState(Date.now);
  const activity = useRef<Activity>(new Map());
  const decoration = useRef<ReturnType<typeof decorate> | null>(null);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    const sync = (event: StorageEvent) => { if (event.key === storageKey) setVisits(readVisits()); };
    window.addEventListener("storage", sync);
    decoration.current = decorate(() => activity.current);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("storage", sync);
      decoration.current?.dispose();
      decoration.current = null;
    };
  }, []);

  useEffect(() => {
    if (!activeId) return;
    const timestamp = Date.now();
    const next = retainVisits({ ...readVisits(), [activeId]: timestamp }, timestamp);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Keep visits for this window. */ }
    setVisits(previous => retainVisits({ ...previous, ...next }, timestamp));
    setNow(timestamp);
  }, [activeId]);

  useEffect(() => {
    activity.current = rankActivity(threads.filter(thread => !thread.isHidden && !thread.isArchived)
      .map(thread => [thread.id, Math.max(thread.updatedAt, visits[thread.id] ?? 0)] as const), now);
    decoration.current?.refresh();
  }, [threads, visits, now]);
  return null;
}

export default definePluginApp(app => {
  app.slots.experimental_appOverlay({ id: "thread-activity", component: ThreadActivity });
});
