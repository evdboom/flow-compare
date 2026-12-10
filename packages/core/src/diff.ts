import { createHash } from "node:crypto";
import { git, mergeBase, resolveCommit } from "./git";

export type FileStatus = "added" | "modified" | "deleted" | "renamed";

export interface Hunk {
  /** Hash of path and changed lines: stable when only line numbers shift, new when content changes. */
  id: string;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  added: number;
  removed: number;
}

export interface ChangedFile {
  /** Path on the head side; for deleted files the path on the base side. */
  path: string;
  /** Base-side path when it differs from `path` (renames). */
  oldPath?: string;
  status: FileStatus;
  binary: boolean;
  hunks: Hunk[];
}

export interface RepoChanges {
  baseSha: string;
  headSha: string;
  files: ChangedFile[];
}

/**
 * Changes between two commits, as shown in a pull request (unified diff with 3 lines of context).
 * Options that user or repo config could change are pinned, so hunk ids are the same on every machine;
 * textconv is off because it would also run commands from repo config.
 */
export async function diffCommits(cwd: string, baseSha: string, headSha: string): Promise<ChangedFile[]> {
  const output = await git(cwd, [
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-relative",
    "--diff-algorithm=myers",
    "--indent-heuristic",
    "--inter-hunk-context=0",
    "--find-renames",
    "--unified=3",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--end-of-options",
    baseSha,
    headSha,
  ]);
  return parseUnifiedDiff(output);
}

/** Resolves refs like a pull request does (head against merge base) and returns the changes. */
export async function collectChanges(cwd: string, base: string, head: string): Promise<RepoChanges> {
  const headSha = await resolveCommit(cwd, head);
  const baseSha = await mergeBase(cwd, base, headSha);
  const files = await diffCommits(cwd, baseSha, headSha);
  if (files.length === 0) {
    throw new Error(
      `No changes to collect between '${base}' and '${head}'. ` +
        `To review a merged pull request, use its merge commit: base '<merge>^1', head '<merge>'.`,
    );
  }
  return { baseSha, headSha, files };
}

const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parseUnifiedDiff(output: string): ChangedFile[] {
  const lines = output.split("\n");
  const files: ChangedFile[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].startsWith("diff --git ")) {
      i++;
      continue;
    }
    const gitHeader = lines[i++];
    let oldPath: string | undefined;
    let newPath: string | undefined;
    let status: FileStatus = "modified";
    let binary = false;

    while (i < lines.length && !lines[i].startsWith("diff --git ") && !lines[i].startsWith("@@")) {
      const line = lines[i++];
      if (line.startsWith("new file mode")) status = "added";
      else if (line.startsWith("deleted file mode")) status = "deleted";
      else if (line.startsWith("rename from ")) {
        status = "renamed";
        oldPath = unquote(line.slice("rename from ".length));
      } else if (line.startsWith("rename to ")) newPath = unquote(line.slice("rename to ".length));
      else if (line.startsWith("--- ")) oldPath = stripPrefix(line.slice(4), "a/") ?? oldPath;
      else if (line.startsWith("+++ ")) newPath = stripPrefix(line.slice(4), "b/") ?? newPath;
      else if (line.startsWith("Binary files ") || line === "GIT binary patch") binary = true;
    }

    if (oldPath === undefined && newPath === undefined) {
      const same = pathFromGitHeader(gitHeader);
      oldPath = same;
      newPath = same;
    }
    const path = status === "deleted" ? (oldPath ?? newPath)! : (newPath ?? oldPath)!;
    const file: ChangedFile = { path, status, binary, hunks: [] };
    if (status === "renamed" && oldPath !== undefined && oldPath !== path) file.oldPath = oldPath;

    const seen = new Map<string, number>();
    while (i < lines.length && lines[i].startsWith("@@")) {
      const header = lines[i++];
      const match = hunkHeader.exec(header);
      if (!match) throw new Error(`Unexpected hunk header '${header}' in ${path}`);
      const changed: string[] = [];
      let added = 0;
      let removed = 0;
      while (i < lines.length && !lines[i].startsWith("@@") && !lines[i].startsWith("diff --git ")) {
        const line = lines[i++];
        if (line.startsWith("+")) {
          added++;
          changed.push(line);
        } else if (line.startsWith("-")) {
          removed++;
          changed.push(line);
        }
      }
      const hash = createHash("sha1").update(`${path}\n${changed.join("\n")}`).digest("hex").slice(0, 12);
      const occurrence = (seen.get(hash) ?? 0) + 1;
      seen.set(hash, occurrence);
      file.hunks.push({
        id: occurrence === 1 ? hash : `${hash}-${occurrence}`,
        header,
        oldStart: Number(match[1]),
        oldLines: match[2] === undefined ? 1 : Number(match[2]),
        newStart: Number(match[3]),
        newLines: match[4] === undefined ? 1 : Number(match[4]),
        added,
        removed,
      });
    }
    files.push(file);
  }
  return files;
}

function stripPrefix(raw: string, prefix: string): string | undefined {
  const value = unquote(raw.replace(/\t$/, ""));
  if (value === "/dev/null") return undefined;
  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

/** `diff --git a/P b/P` for entries without ---/+++ lines (mode-only changes, unchanged binaries). */
function pathFromGitHeader(header: string): string {
  const rest = header.slice("diff --git ".length);
  if (rest.startsWith('"')) {
    const end = findClosingQuote(rest);
    return unquote(rest.slice(0, end + 1)).slice(2);
  }
  const length = (rest.length - " ".length) / 2;
  return rest.slice(2, length);
}

function findClosingQuote(value: string): number {
  for (let i = 1; i < value.length; i++) {
    if (value[i] === "\\") i++;
    else if (value[i] === '"') return i;
  }
  throw new Error(`Unterminated quoted path '${value}'`);
}

const escapes: Record<string, string> = { n: "\n", t: "\t", '"': '"', "\\": "\\", a: "\x07", b: "\b", f: "\f", r: "\r", v: "\v" };

/** Git C-style quoting, used for paths with quotes, backslashes or control characters. */
function unquote(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"')) return value;
  const bytes: number[] = [];
  const body = value.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== "\\") {
      bytes.push(...Buffer.from(ch, "utf8"));
      continue;
    }
    const next = body[++i];
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(body.slice(i, i + 3), 8));
      i += 2;
    } else {
      bytes.push(...Buffer.from(escapes[next] ?? next, "utf8"));
    }
  }
  return Buffer.from(bytes).toString("utf8");
}
