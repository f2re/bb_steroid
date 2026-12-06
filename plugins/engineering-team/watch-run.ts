import { useEffect } from "react";

type Watcher = { callbacks: Set<() => void>; timer: ReturnType<typeof setInterval> };
const watchers = new Map<string, Watcher>();

export function useWatchRun(key: string | null, watch: boolean, refresh: () => Promise<unknown>) {
  useEffect(() => {
    if (!key || !watch) return;
    let watcher = watchers.get(key);
    if (!watcher) {
      const callbacks = new Set<() => void>();
      const timer = setInterval(() => {
        if (document.visibilityState === "visible") callbacks.values().next().value?.();
      }, 4500);
      watcher = { callbacks, timer };
      watchers.set(key, watcher);
    }
    const current = watcher;
    const callback = () => { void refresh().catch(() => {}); };
    current.callbacks.add(callback);
    return () => {
      current.callbacks.delete(callback);
      if (!current.callbacks.size) {
        clearInterval(current.timer);
        watchers.delete(key);
      }
    };
  }, [key, watch, refresh]);
}
