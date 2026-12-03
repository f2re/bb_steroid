import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify, TextDecoder } from "node:util";
import { createTwoFilesPatch } from "diff";
import type { FileChange, FileState, Snapshot } from "./contract.ts";

const execute = promisify(execFile);
const MAX_FILES = 2000;
const MAX_TEXT = 64 * 1024;
const MAX_SNAPSHOT_TEXT = 1024 * 1024;
const MAX_PATCH = 48 * 1024;
const MAX_REPORT = 650 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const excludedDirectories = new Set([
  ".git", ".hg", ".svn", ".jj", ".agents", ".codex", ".claude", ".aws", ".ssh", ".gnupg",
  ".secrets", "secrets", ".credentials", "credentials",
  "node_modules", ".venv", "__pycache__", ".cache", ".next", ".turbo",
]);

export function reviewablePath(path: string): boolean {
  const parts = path.split(/[/\\]/);
  const name = parts.at(-1)!.toLowerCase();
  return !isAbsolute(path) && !parts.some((part) => !part || part === ".." || part === "." ||
    excludedDirectories.has(part.toLowerCase())) &&
    !/[\x00-\x1f\x7f]/.test(path) &&
    !/^(\.env($|[._-])|\.npmrc$|\.netrc$|\.pypirc$|id_(rsa|ed25519|ecdsa|dsa)$|credentials([._-]|$)|secrets?([._-]|$))|\.(pem|key|p12|pfx|kdbx)$/i.test(name);
}

export function recordedEditPath(value: string, workspace: string | null | undefined) {
  const path = value.replaceAll("\\", "/");
  const root = workspace?.replaceAll("\\", "/").replace(/\/+$/, "");
  // Preserve the original identity when the journal points outside the BB workspace.
  const relative = root && path.startsWith(root + "/") ? path.slice(root.length + 1) : path;
  const check = relative.replace(/^(?:[a-z]:)?\/+/i, "");
  if (relative.length > 4096 || /^[a-z]:[^/]|^[a-z][a-z0-9+.-]*:\/\//i.test(relative)) return null;
  return reviewablePath(check) ? relative : null;
}

function absent(error: unknown): boolean {
  return ["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "");
}

function fileState(path: string, bytes: Buffer, mode: string): FileState {
  let text: string | null = null;
  if (bytes.length <= MAX_TEXT && !bytes.includes(0)) {
    try { text = decoder.decode(bytes); } catch { /* Двоичный файл. */ }
  }
  return { path, fingerprint: mode + ":" + createHash("sha256").update(bytes).digest("hex"), text };
}

function git(root: string, signal: AbortSignal, ...args: string[]) {
  return execute("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
    cwd: root, signal, maxBuffer: 2 * 1024 * 1024, encoding: "buffer",
  }).then(({ stdout }) => stdout);
}

async function diskFile(root: string, path: string, signal: AbortSignal): Promise<FileState | null> {
  signal.throwIfAborted();
  const fullPath = join(root, path);
  try {
    if (await realpath(fullPath) !== fullPath) return null;
    const stat = await lstat(fullPath);
    if (!stat.isFile()) return null;
    const mode = stat.mode & 0o111 ? "100755" : "100644";
    if (stat.size > MAX_TEXT) {
      return { path, text: null, fingerprint: mode + ":" + stat.size + ":" + stat.mtimeMs + ":" + stat.ctimeMs };
    }
    const file = await open(fullPath, "r");
    try {
      const buffer = Buffer.alloc(MAX_TEXT + 1);
      const { bytesRead } = await file.read(buffer);
      return fileState(path, buffer.subarray(0, bytesRead), mode);
    } finally {
      await file.close();
    }
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
}

async function headFile(root: string, head: string, path: string, signal: AbortSignal) {
  const entry = (await git(root, signal, "--literal-pathspecs", "ls-tree", "-z", head, "--", path)).toString();
  const match = /^(100644|100755) blob ([a-f0-9]+)\t/.exec(entry);
  if (!match) return null;
  const [, mode, hash] = match;
  const size = Number(await git(root, signal, "cat-file", "-s", hash));
  if (size > MAX_TEXT) return { path, text: null, fingerprint: mode + ":git:" + hash };
  return fileState(path, await git(root, signal, "cat-file", "blob", hash), mode);
}

function gitPaths(output: Buffer, offset = 0) {
  return output.toString().split("\x00").filter(Boolean).map((value) => value.slice(offset)).filter(reviewablePath);
}

async function walk(root: string, signal: AbortSignal) {
  const paths: string[] = [];
  let incomplete = false;
  let visited = 0;
  async function visit(directory: string) {
    signal.throwIfAborted();
    for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
      const path = directory ? directory + "/" + entry.name : entry.name;
      if (!reviewablePath(path)) continue;
      if (++visited > MAX_FILES * 2 || paths.length >= MAX_FILES) {
        incomplete = true;
        return;
      }
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) paths.push(path);
      if (incomplete) return;
    }
  }
  await visit("");
  return { paths, incomplete };
}

async function inventory(root: string, useGit: boolean, signal: AbortSignal) {
  if (!useGit) return { head: null, ...await walk(root, signal) };
  const [head, status] = await Promise.all([
    git(root, signal, "rev-parse", "--verify", "HEAD").then((result) => result.toString().trim(), () => null),
    git(root, signal, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=all"),
  ]);
  const paths = gitPaths(status, 3);
  return { head, paths: paths.slice(0, MAX_FILES), incomplete: paths.length > MAX_FILES };
}

export async function snapshot(path: string, signal: AbortSignal): Promise<Snapshot> {
  const root = await realpath(path);
  const gitRoot = await git(root, signal, "rev-parse", "--show-toplevel")
    .then((output) => output.toString().trim(), () => null);
  const useGit = gitRoot !== null && resolve(gitRoot) === root;
  const { head, paths, incomplete } = await inventory(root, useGit, signal);
  const files: FileState[] = [];
  let bytes = 0;
  for (const file of paths) {
    const record = await diskFile(root, file, signal);
    if (!record) {
      files.push({ path: file, text: null, fingerprint: "" });
      continue;
    }
    bytes += Buffer.byteLength(record.text ?? "");
    if (bytes > MAX_SNAPSHOT_TEXT) record.text = null;
    files.push(record);
  }
  return { git: useGit, head, incomplete, files };
}

export async function changes(path: string, before: Snapshot, signal: AbortSignal) {
  const root = await realpath(path);
  const after = await inventory(root, before.git, signal);
  const previous = new Map(before.files.map((entry) => [entry.path, entry]));
  const paths = new Set([...previous.keys(), ...after.paths]);
  if (before.git && before.head !== after.head) {
    const range = before.head && after.head ? ["diff", "--no-ext-diff", "--name-only", "--no-renames", "-z", before.head, after.head]
      : ["ls-tree", "-r", "--name-only", "-z", (before.head ?? after.head)!];
    for (const file of gitPaths(await git(root, signal, ...range))) paths.add(file);
  }
  const files: FileChange[] = [];
  let patchBytes = 0;
  let partial = before.incomplete || after.incomplete || paths.size > MAX_FILES;
  for (const file of [...paths].sort().slice(0, MAX_FILES)) {
    if (!reviewablePath(file)) continue;
    if (!before.git && ((before.incomplete && !previous.has(file)) || (after.incomplete && !after.paths.includes(file)))) continue;
    if (before.git && before.incomplete && !previous.has(file)) continue;
    const rel = relative(root, join(root, file));
    if (rel.startsWith(".." + sep) || isAbsolute(rel)) continue;
    const original = previous.get(file) ?? (before.head ? await headFile(root, before.head, file, signal) : null);
    const current = await diskFile(root, file, signal);
    const old = original?.fingerprint ? original : null;
    if (old?.fingerprint === current?.fingerprint) continue;
    const oldText = old ? old.text : "";
    const newText = current ? current.text : "";
    let patch: string | null = null;
    if (oldText !== null && newText !== null && oldText !== newText) {
      const unified = createTwoFilesPatch(file, file, oldText, newText, undefined, undefined, { context: 3, timeout: 200 });
      const firstHunk = unified?.indexOf("\n@@ ") ?? -1;
      if (unified && firstHunk >= 0) patch = unified.slice(firstHunk + 1);
    }
    const size = Buffer.byteLength(patch ?? "");
    if (size > MAX_PATCH || patchBytes + size > MAX_REPORT) patch = null;
    else patchBytes += size;
    if (!patch && (oldText === null || newText === null || oldText !== newText)) partial = true;
    files.push({ path: file, status: !old ? "added" : !current ? "deleted" : "modified", patch });
  }
  return { files, partial };
}
