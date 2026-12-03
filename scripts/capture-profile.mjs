import { bb } from "./bb.mjs";

const generalKeys = [
  "allowFastServiceTier", "confirmDesktopQuit", "confirmThreadArchive",
  "defaultProviderId", "idleProviderSessionTimeoutMinutes", "keepHistoryAfterContextClear",
  "managedBranchPrefix", "providerOrder", "resumeThreadsAfterRestart",
  "showDiagnosticEvents", "showKeyboardHints",
  "steerActiveThreadOnEnter", "streamerMode", "summarizeShellCommands",
  "telemetryEnabled", "terminalCopyOnSelect",
];
const uiKeys = [
  "sidebar.pluginPanelOrder", "sidebar.visiblePluginPanels", "sidebar.footerOrder",
  "sidebar.hiddenFooterItems", "sidebar.navigationProvider", "sidebar.threadListProvider",
  "sidebar.updates.providerCli", "composer.provider", "diff.provider", "sourceCode.provider",
  "threadHeader.titleProvider", "threadRail.outlineProvider", "fileOpener.byExtension",
  "codeFence.byLanguage", "messageDirective.byName", "infoPanel.collapsedSections",
  "threadContextCard.pinned", "threadContextCard.collapsedSections",
];
const threadListKeys = [
  "chronologicalSort", "environmentGrouping", "groupByReadStatus", "organizationMode",
  "rowActions", "showEmptyProjects", "showProviderIcons", "showRowMetadata",
  "sortDirection", "threadLifecycles",
];

const pick = (object, keys) => Object.fromEntries(keys.filter((key) => key in object).map((key) => [key, object[key]]));
const settings = bb(["settings", "show"]);
const ui = bb(["settings", "ui", "list"]).preferences;
const running = new Set(bb(["plugin", "list"]).plugins.filter(({ status }) => status === "running").map(({ id }) => id));
const pluginSettings = {
  "bb--git": ["showGitChanges", "showCommitButton"],
  "bb--github-pr-status": ["showPullRequest"],
  "next-step": ["enabled"],
  "agent-graph": ["windowHours", "maxThreads", "overviewTurns", "threadTurns"],
  "antigravity-plus": ["autoOpenSwarmBoard", "commandDescriptionsEnabled", "subagentsDisabled"],
  "mcp-hub": ["kimiCode", "claudeCode", "opencode", "cursor", "codex", "injectOpencode"],
};
const profile = {
  version: 1,
  appearance: pick(settings.appearance, ["themeId", "faviconColor"]),
  general: pick(settings.generalSettings, generalKeys),
  completedTurns: Object.fromEntries(Object.entries(settings.generalSettings.providerCompletedTurnDisplay).sort()),
  ui: Object.fromEntries(Object.entries(pick(ui, uiKeys)).filter(([, entry]) => entry.revision > 0)
    .map(([key, entry]) => [key, entry.value])),
  keyboard: settings.keybindingOverrides,
  aiServices: bb(["settings", "ai-services"]).selections,
  threadList: running.has("thread-list") ? pick(bb(["thread-list", "prefs", "list"]), threadListKeys) : {},
  plugins: Object.fromEntries(Object.entries(pluginSettings).filter(([id]) => running.has(id)).map(([id, keys]) =>
    [id, pick(bb(["plugin", "config", id]).values, keys)])),
};

process.stdout.write(JSON.stringify(profile, null, 2) + "\n");
