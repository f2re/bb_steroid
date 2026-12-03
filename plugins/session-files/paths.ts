const privateSegment = /^(\.git|\.hg|\.svn|\.aws|\.ssh|\.gnupg|\.env([._-].*)?|\.npmrc|\.netrc|\.pypirc|credentials([._-].*)?|secrets?([._-].*)?)$/i;

export function recordedFilePath(value: string, workspace: string | null | undefined): string | null {
  const path = value.replaceAll("\\", "/");
  const root = workspace?.replaceAll("\\", "/").replace(/\/+$/, "");
  if (!path || path.length > 4096 || /[\x00-\x1f\x7f]|\.(pem|key|p12|pfx|kdbx)$/i.test(path) ||
      /^[a-z]:[^/]|^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return null;

  const parts = path.split("/").filter(Boolean);
  if (!parts.length || parts.some((part) => part === ".." || part === "." || privateSegment.test(part))) return null;

  const normalize = (input: string) => /^[a-z]:\//i.test(input) ? input.toLowerCase() : input;
  if (root && normalize(path).startsWith(normalize(root) + "/")) return path.slice(root.length + 1);
  return path;
}
