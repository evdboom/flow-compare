import { execFile } from "node:child_process";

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

/** File content at a commit; the caller only asks for paths the diff reports for that side. */
export function showFile(cwd: string, sha: string, path: string): Promise<string> {
  assertRef(sha);
  return git(cwd, ["show", `${sha}:${path}`]);
}
