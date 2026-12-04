export function fileLabel(path: string) {
  const normalized = path.replaceAll("\\", "/");
  const absolute = /^(?:[a-z]:)?\//i.test(normalized);
  const folders = normalized.replace(/^(?:[a-z]:)?\/+/i, "").split("/").filter(Boolean);
  const name = folders.pop() ?? path;
  if (!folders.length) return { name, folder: absolute ? "/" : "Корень" };
  if (absolute) return { name, folder: ["…", ...folders.slice(-2)].join("/") };
  const compact = folders.length > 3 ? [folders[0], "…", ...folders.slice(-2)] : folders;
  return { name, folder: compact.join("/") };
}
