import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { parse } from "yaml";
import { diffCommits, type ChangedFile } from "./diff";
import { mergeBase, resolveCommit } from "./git";
import { flowSchema, type FlowDocument, type FlowRepo } from "./schema";
import { validateFlow, type Issue } from "./validate";

export interface LoadedFlow {
  file: string;
  doc: FlowDocument;
}

export interface CheckedFlow extends LoadedFlow {
  /** Changed files per repo id, computed from the pinned SHAs. */
  changes: Map<string, ChangedFile[]>;
  issues: Issue[];
}

export async function loadFlow(file: string): Promise<LoadedFlow> {
  const absolute = resolve(file);
  const result = flowSchema.safeParse(parse(await readFile(absolute, "utf8")));
  if (!result.success) {
    const details = result.error.issues.map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new Error(`${absolute} is not a valid flow document:\n${details}`);
  }
  return { file: absolute, doc: result.data };
}

export function repoDirectory(flowFile: string, repo: FlowRepo): string {
  return isAbsolute(repo.path) ? repo.path : resolve(dirname(flowFile), repo.path);
}

/** Loads a flow, diffs every repo at its pinned SHAs and validates the document against those diffs. */
export async function checkFlow(file: string): Promise<CheckedFlow> {
  const loaded = await loadFlow(file);
  const changes = new Map<string, ChangedFile[]>();
  const issues: Issue[] = [];
  for (const repo of loaded.doc.repos) {
    const cwd = repoDirectory(loaded.file, repo);
    changes.set(repo.id, await diffCommits(cwd, repo.baseSha, repo.headSha));
    issues.push(...(await staleness(cwd, repo)));
  }
  issues.push(...validateFlow(loaded.doc, changes));
  return { ...loaded, changes, issues };
}

async function staleness(cwd: string, repo: FlowRepo): Promise<Issue[]> {
  const stale = (message: string): Issue[] => [{ severity: "warning", code: "stale", message }];
  let headSha: string;
  try {
    headSha = await resolveCommit(cwd, repo.head);
  } catch {
    return stale(`Repo '${repo.id}': head '${repo.head}' cannot be resolved; the flow shows ${repo.headSha.slice(0, 8)}`);
  }
  if (headSha !== repo.headSha) {
    return stale(`Repo '${repo.id}': '${repo.head}' moved to ${headSha.slice(0, 8)}; the flow shows ${repo.headSha.slice(0, 8)}`);
  }
  const baseSha = await mergeBase(cwd, repo.base, headSha).catch(() => undefined);
  if (baseSha !== repo.baseSha) {
    return stale(`Repo '${repo.id}': merge base with '${repo.base}' is now ${baseSha?.slice(0, 8) ?? "unknown"}; the flow shows ${repo.baseSha.slice(0, 8)}`);
  }
  return [];
}
