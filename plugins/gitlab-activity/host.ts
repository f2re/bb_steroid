import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { promisify } from "node:util";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostApi } from "./contract.ts";
import { inspect, post, sync } from "./gitlab.ts";

const exec = promisify(execFile);
const pathKey = (path: string) => createHash("sha256").update(path).digest("hex").slice(0, 24);

export function remoteProject(remote: string, host: string) {
  try {
    const scp = /^(?:[^@/]+@)?([^:/]+):([^/].*)$/.exec(remote);
    const url = new URL(scp ? `ssh://${scp[1]}/${scp[2]}` : remote);
    const sameHost = url.protocol === "ssh:" ? url.hostname === host.split(":")[0] : url.host === host;
    if (!sameHost || !["ssh:", "https:", "http:"].includes(url.protocol)) return null;
    const path = url.pathname.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
    return /^[\w.-]+(?:\/[\w.-]+)+$/.test(path) ? path : null;
  } catch { return null; }
}

export default experimental_defineHostEntry({
  contract: hostApi,
  handlers: {
    sync: ({ host, projects }, { signal }) => sync(host, projects, signal),
    inspect: ({ host, ...target }, { signal }) => inspect(host, target, signal),
    post: ({ host, ...input }, { signal }) => post(host, input, signal),
    async worktree({ path, host }, { signal }) {
      const git = (...args: string[]) => exec("git", args, { cwd: path, signal, timeout: 2400, maxBuffer: 65_536 })
        .then(({ stdout }) => stdout.trim()).catch(() => "");
      const [remote, branch, directory] = await Promise.all([
        git("remote", "get-url", "origin"), git("branch", "--show-current"), git("rev-parse", "--show-toplevel"),
      ]);
      const repo = remoteProject(remote, host);
      const key = pathKey(directory || path);
      if (!repo) return { repo, branch: branch || null, key, trees: [], branches: [] };
      const [trees, email, refs, defaultRef] = await Promise.all([
        git("worktree", "list", "--porcelain", "-z"), git("config", "--get", "user.email"),
        git("for-each-ref", "--count=100", "--sort=-committerdate",
          "--format=%(refname:short)%00%(committerdate:unix)%00%(authoremail:trim)", "refs/heads"),
        git("symbolic-ref", "--short", "refs/remotes/origin/HEAD"),
      ]);
      return {
        repo, branch: branch || null, key,
        trees: trees.split("\0\0").slice(0, 24).flatMap((block) => {
          const lines = block.split("\0");
          const path = lines.find((line) => line.startsWith("worktree "))?.slice(9);
          if (!path) return [];
          const branch = lines.find((line) => line.startsWith("branch refs/heads/"))?.slice(18);
          return [{ key: pathKey(path), name: basename(path), branch: branch || null }];
        }),
        branches: !email ? [] : refs.split("\n").flatMap((row) => {
          const [name, seconds, author] = row.split("\0");
          const lastCommitAt = Number(seconds) * 1000;
          return author?.toLowerCase() === email.toLowerCase() && name && name !== defaultRef.replace(/^origin\//, "") &&
            Number.isFinite(lastCommitAt) && lastCommitAt > 0 ? [{ name, lastCommitAt }] : [];
        }).slice(0, 18),
      };
    },
  },
});
