import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { HistoryFile } from "./contract.ts";

const exec = promisify(execFile);
const git = (cwd: string, signal: AbortSignal, ...args: string[]) =>
  exec("git", ["--no-optional-locks", "--no-pager", "-c", "core.fsmonitor=false", ...args], {
    cwd, signal, encoding: "utf8", maxBuffer: 128 * 1024,
  }).then(({ stdout }) => stdout);

export function parseCommits(content: string): HistoryFile["commits"] {
  const fields = content.split("\0");
  const commits: HistoryFile["commits"] = [];
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const [sha, author, date, subject] = fields.slice(i, i + 4);
    if (!/^[a-f0-9]{40,64}$/.test(sha) || !author || !Number.isFinite(Date.parse(date))) continue;
    commits.push({ sha, author: author.slice(0, 160), date, subject: subject.slice(0, 180) });
  }
  return commits;
}

function allowed(path: string) {
  return !/[\x00-\x1f\x7f]/.test(path) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(path) &&
    !path.split(/[/\\]/).some((part) => /^(\.{1,2}|\.git|\.aws|\.ssh|\.env([._-].*)?|secrets?|credentials)$/i.test(part)) &&
    !/\.(pem|key|p12|pfx)$/i.test(path);
}

async function closestDirectory(path: string) {
  let directory = dirname(path);
  while (directory !== dirname(directory)) {
    const actual = await realpath(directory).catch(() => null);
    if (actual) return actual;
    directory = dirname(directory);
  }
  return null;
}

export async function readGitHistory(workspace: string, paths: string[], signal: AbortSignal): Promise<HistoryFile[]> {
  const repositories = new Map<string, Promise<string | null>>();
  return Promise.all(paths.map(async (path): Promise<HistoryFile> => {
    const unavailable = { path, status: "unavailable" as const, commits: [] };
    if (!allowed(path)) return unavailable;
    try {
      const fullPath = isAbsolute(path) ? path : resolve(workspace, path);
      const directory = await closestDirectory(fullPath);
      if (!directory) return unavailable;
      let repository = repositories.get(directory);
      if (!repository) {
        repository = git(directory, signal, "rev-parse", "--show-toplevel").then((output) => output.trim() || null, () => null);
        repositories.set(directory, repository);
      }
      const root = await repository;
      if (!root) return unavailable;
      const rel = relative(root, fullPath);
      if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) return unavailable;
      const output = await git(root, signal, "--literal-pathspecs", "log", "--no-show-signature",
        "--follow", "-n", "4", "-z", "--format=%H%x00%an%x00%aI%x00%s", "--", rel);
      const commits = parseCommits(output);
      return { path, commits, status: commits.length ? "found" : "empty" };
    } catch {
      return unavailable;
    }
  }));
}
