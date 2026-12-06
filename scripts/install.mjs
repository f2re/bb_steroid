import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { bb, root } from "./bb.mjs";

const flags = new Set(process.argv.slice(2));
const valid = ["--addons", "--plugins-only", "--dry-run", "--help"];
if (flags.has("--help") || [...flags].some((flag) => !valid.includes(flag))) {
  console.log("node scripts/install.mjs [--addons] [--plugins-only] [--dry-run]");
  process.exit(flags.has("--help") ? 0 : 2);
}

const json = (file) => JSON.parse(readFileSync(resolve(root, file), "utf8"));
const collection = json(".bb/plugins.json");
const profile = json("profiles/personal.json");
const addons = flags.has("--addons") ? json("profiles/addons.json") : {};
const prompts = json("prompts/index.json");
const bbBinary = process.env.BB_CLI || "bb";
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

if (profile.version !== 1) throw new Error("Неизвестный формат профиля.");

function run(binary, args, cwd = root, display = args) {
  console.log([binary, ...display].map((arg) => /\s/.test(arg) ? JSON.stringify(arg) : arg).join(" "));
  if (flags.has("--dry-run")) return;
  if (process.platform === "win32" && binary === "npm.cmd") {
    execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/c", binary, ...args], { cwd, stdio: "inherit" });
    return;
  }
  execFileSync(binary, args, { cwd, stdio: "inherit" });
}

const command = (...args) => run(bbBinary, args);
const inventory = new Map(flags.has("--dry-run") ? [] : bb(["plugin", "list"]).plugins.map((plugin) => [plugin.id, plugin]));
const settingValue = (value) => typeof value === "string" ? value : JSON.stringify(value);
if (!inventory.get("workflows")?.enabled) command("plugin", "enable", "workflows");

for (const { name, source } of collection.plugins) {
  const path = resolve(root, source);
  run(npm, ["ci", "--ignore-scripts", "--include=dev"], path, ["ci", "--ignore-scripts", "--include=dev", `(${source})`]);
  command("plugin", "install", path, "--yes");
  if (inventory.get(name)?.enabled === false) command("plugin", "enable", name);
}
for (const [id, source] of Object.entries(addons)) {
  const installed = inventory.get(id);
  if (!installed) command("plugin", "install", source, "--yes");
  else if (!installed.enabled) command("plugin", "enable", id);
}
if (flags.has("--plugins-only")) process.exit(0);

const { themeId, faviconColor } = profile.appearance;
if (themeId) command("theme", "set", themeId, ...(faviconColor ? ["--favicon-color", faviconColor] : []));
const providers = flags.has("--dry-run") ? null : new Set(
  bb(["settings", "completed-turns"]).map(({ providerId }) => providerId),
);
for (const [key, value] of Object.entries(profile.general)) {
  if (key === "defaultProviderId" && value && providers && !providers.has(value)) {
    console.log(`Провайдер ${value} пока недоступен. Текущий провайдер по умолчанию сохранён.`);
    continue;
  }
  command("settings", "general", key, settingValue(value));
}
for (const [provider, mode] of Object.entries(profile.completedTurns)) {
  if (providers && !providers.has(provider)) {
    console.log(`Настройка завершённых ответов для ${provider} отложена до подключения провайдера.`);
    continue;
  }
  command("settings", "completed-turns", provider, mode);
}
for (const [key, value] of Object.entries(profile.ui)) command("settings", "ui", "set", key, settingValue(value));
for (const [key, binding] of Object.entries(profile.keyboard)) {
  if (typeof binding !== "string" && binding !== null) throw new Error(`Неподдерживаемый формат сочетания ${key}`);
  command("settings", "keyboard", "set", key, binding ?? "disabled");
}
for (const [task, selection] of Object.entries(profile.aiServices)) {
  if (selection.mode === "automatic" || selection.mode === "off") command("settings", "ai-services", "set", task, selection.mode);
  else if (selection.serviceId && selection.pluginId) command("settings", "ai-services", "set", task, selection.serviceId, "--plugin", selection.pluginId);
  else throw new Error(`Неподдерживаемый формат службы ${task}`);
}
const available = new Set(flags.has("--dry-run") ? ["thread-list", ...Object.keys(profile.plugins)] :
  bb(["plugin", "list"]).plugins.filter(({ status }) => status === "running").map(({ id }) => id));
if (available.has("thread-list")) {
  for (const [key, value] of Object.entries(profile.threadList)) command("thread-list", "prefs", "set", key, JSON.stringify(value));
}
for (const [id, settings] of Object.entries(profile.plugins)) {
  if (!available.has(id)) continue;
  for (const [key, value] of Object.entries(settings)) command("plugin", "config", id, "set", key, settingValue(value));
}
if (!inventory.get("bb--prompt-library")?.enabled) command("plugin", "enable", "bb--prompt-library");
for (const { title, file } of prompts) {
  if (isAbsolute(file) || file.split(/[\\/]/).includes("..")) throw new Error("Путь к промпту должен быть внутри prompts.");
  const prompt = readFileSync(resolve(root, "prompts", file), "utf8").trim();
  if (!prompt) throw new Error(`Пустой промпт ${file}`);
  run(bbBinary, ["prompts", "star", "--title", title, "--", prompt], root, ["prompts", "star", "--title", title, `(${file})`]);
}
