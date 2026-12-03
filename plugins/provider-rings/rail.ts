import type { PluginContentScriptContext } from "@get-bb/plugin-sdk/app";

let target: HTMLDivElement | null = null;
const watchers = new Set<() => void>();

export function railTarget() {
  return target;
}

export function watchRailTarget(watcher: () => void) {
  watchers.add(watcher);
  return () => { watchers.delete(watcher); };
}

function setTarget(next: HTMLDivElement | null) {
  if (target === next) return;
  target = next;
  for (const watcher of watchers) watcher();
}

export function mountRail({ pluginId, signal }: PluginContentScriptContext) {
  const root = document.createElement("div");
  root.dataset.bbPluginRoot = "";
  root.dataset.bbPlugin = pluginId;
  root.className = "provider-rings-root";
  function attach() {
    if (signal.aborted) return;
    const rail = document.querySelector('nav[data-sidebar-navigation-placement="rail"]');
    if (rail && root.parentElement !== rail) rail.append(root);
    else if (!rail && root.parentElement) root.remove();
    setTarget(rail ? root : null);
  }
  const observer = new MutationObserver(attach);
  observer.observe(document.body, { subtree: true, childList: true });
  attach();
  return () => {
    observer.disconnect();
    root.remove();
    setTarget(null);
  };
}
