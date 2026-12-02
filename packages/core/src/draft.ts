import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { stringify } from "yaml";
import { collectChanges, type ChangedFile } from "./diff";
import { currentBranch, resolveCommit, topLevel } from "./git";
import type { FlowDocument, FlowNode } from "./schema";

export interface DraftOptions {
  /** Any directory inside the repository; defaults to the current directory. */
  repoPath?: string;
  base: string;
  /** Defaults to the current branch, or the commit when HEAD is detached. */
  head?: string;
  /** Defaults to `<repo>/.flow-compare/<head>.flow.yaml`. */
  out?: string;
  force?: boolean;
}

export interface DraftResult {
  file: string;
  doc: FlowDocument;
}

/** Folder for flows inside the reviewed repo; it ignores itself so drafts never end up in the branch. */
const flowFolder = ".flow-compare";

/**
 * Writes a draft flow with one node per changed file. It is complete (validates without errors)
 * but follows the diff, not the code flow; the flow-compare skill curates it.
 */
export async function createDraftFlow(options: DraftOptions): Promise<DraftResult> {
  const root = await topLevel(resolve(options.repoPath ?? "."));
  const head = await headOrCurrent(root, options.head);
  const changes = await collectChanges(root, options.base, head);

  const repoId = slug(basename(root)) || "repo";
  const defaultFolder = join(root, flowFolder);
  const file = options.out ? resolve(options.out) : join(defaultFolder, `${fileName(head, changes.headSha)}.flow.yaml`);
  const doc: FlowDocument = {
    version: 1,
    title: `${head} into ${options.base}`,
    status: "draft",
    repos: [
      {
        id: repoId,
        path: relative(dirname(file), root).replaceAll("\\", "/") || ".",
        base: options.base,
        head,
        baseSha: changes.baseSha,
        headSha: changes.headSha,
      },
    ],
    nodes: draftNodes(repoId, changes.files),
    edges: [],
    tours: [],
    ignored: [],
  };

  await mkdir(dirname(file), { recursive: true });
  if (dirname(file) === defaultFolder) await writeIfMissing(join(defaultFolder, ".gitignore"), "*\n");
  try {
    await writeFile(file, stringify(doc), { encoding: "utf8", flag: options.force ? "w" : "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`${file} already exists; use force to overwrite it`);
    }
    throw error;
  }
  return { file, doc };
}

/** The given head, else the current branch, else the commit when HEAD is detached. */
export async function headOrCurrent(cwd: string, head: string | undefined): Promise<string> {
  return head ?? (await currentBranch(cwd)) ?? (await resolveCommit(cwd, "HEAD"));
}

function draftNodes(repo: string, files: ChangedFile[]): FlowNode[] {
  const used = new Set<string>();
  return files.map((f) => {
    const base = slug(f.path) || "file";
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return { id, repo, file: f.path, label: basename(f.path), remark: describe(f) };
  });
}

function describe(f: ChangedFile): string {
  const parts: string[] = [f.status];
  if (f.oldPath) parts.push(`from ${f.oldPath}`);
  if (f.binary) parts.push("binary");
  if (f.hunks.length > 0) {
    const added = f.hunks.reduce((sum, h) => sum + h.added, 0);
    const removed = f.hunks.reduce((sum, h) => sum + h.removed, 0);
    parts.push(`${f.hunks.length} hunk${f.hunks.length === 1 ? "" : "s"}, +${added} -${removed}`);
  }
  return `Draft: ${parts.join(", ")}.`;
}

/** A detached head is a full SHA; shorten it so the file name stays readable. */
function fileName(head: string, headSha: string): string {
  return (head !== headSha && slug(head)) || headSha.slice(0, 12);
}

function slug(value: string): string {
  return value.replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "");
}

async function writeIfMissing(file: string, content: string): Promise<void> {
  try {
    await writeFile(file, content, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}
