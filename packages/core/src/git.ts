import { execFile } from "node:child_process";
import { resolve } from "node:path";

const maxBuffer = 512 * 1024 * 1024;

/** Runs git without a shell, so refs and paths are never interpreted by a shell. */
export function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-c", "core.quotepath=false", ...args],
      { cwd, maxBuffer, windowsHide: true, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`git ${args.join(" ")} failed in ${cwd}: ${stderr.trim() || error.message}`));
        } else {
          resolve(stdout);
        }
      },
    );
  });
}

function assertRef(ref: string): void {
  if (ref.length === 0 || ref.startsWith("-")) {
    throw new Error(`Invalid git ref '${ref}'`);
  }
}

export async function resolveCommit(cwd: string, ref: string): Promise<string> {
  assertRef(ref);
  return (await git(cwd, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`])).trim();
}

export async function topLevel(cwd: string): Promise<string> {
  return (await git(cwd, ["rev-parse", "--show-toplevel"])).trim();
}

/**
 * The git top level spelled from `cwd`, unlike `topLevel`, which resolves symlinks and Windows short names. Use it
 * for paths that are opened or watched next to the user's own paths, so one file has one spelling.
 */
export async function workingTopLevel(cwd: string): Promise<string> {
  return resolve(cwd, (await git(cwd, ["rev-parse", "--show-cdup"])).trim() || ".");
}

/** Current branch name, or undefined when HEAD is detached. */
export async function currentBranch(cwd: string): Promise<string | undefined> {
  const name = (await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  return name === "HEAD" ? undefined : name;
}

export async function mergeBase(cwd: string, base: string, head: string): Promise<string> {
  assertRef(base);
  assertRef(head);
  return (await git(cwd, ["merge-base", "--end-of-options", base, head])).trim();
}

/**
 * Repository-relative paths whose working-tree state differs from `sha`, whether through later commits,
 * staged or unstaged edits, deletions, or untracked files. Only `paths` are checked.
 */
export async function changedSince(cwd: string, sha: string, paths: string[]): Promise<Set<string>> {
  assertRef(sha);
  // Paths in a flow are relative to the top level; literal pathspecs keep '*' and '?' in names from matching other files.
  const batches: string[][] = [];
  let length = Infinity;
  for (const spec of paths.map((path) => `:(top,literal)${path}`)) {
    // Windows limits a command line to 32K characters, so large flows are checked in several calls.
    if (length + spec.length > 16_000) {
      batches.push([]);
      length = 0;
    }
    batches[batches.length - 1].push(spec);
    length += spec.length + 1;
  }
  // Without optional locks git does not rewrite the index, so file watchers that trigger this call do not trigger themselves.
  const output = await Promise.all(batches.flatMap((specs) => [
    git(cwd, ["--no-optional-locks", "diff", "--name-only", "--no-renames", "--no-relative", "-z", sha, "--", ...specs]),
    git(cwd, ["--no-optional-locks", "ls-files", "--others", "--exclude-standard", "--full-name", "-z", "--", ...specs]),
  ]));
  return new Set(output.join("").split("\0").filter((path) => path.length > 0));
}

/** File content at a commit; the caller only asks for paths the diff reports for that side. */
export function showFile(cwd: string, sha: string, path: string): Promise<string> {
  assertRef(sha);
  return git(cwd, ["show", `${sha}:${path}`]);
}
