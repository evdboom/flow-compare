import { resolve } from "node:path";
import { checkFlow, collectChanges, headOrCurrent, topLevel, type CheckedFlow, type RepoChanges } from "@flow-compare/core";

/** Compact JSON for agents: everything needed to write nodes, without hunk bodies. */
export async function collectSummary(
  repoPath: string,
  base: string,
  head: string | undefined,
): Promise<RepoChanges & { path: string; base: string; head: string }> {
  const path = await topLevel(resolve(repoPath));
  const resolvedHead = await headOrCurrent(path, head);
  return { path, base, head: resolvedHead, ...(await collectChanges(path, base, resolvedHead)) };
}

export interface ValidateSummary {
  file: string;
  valid: boolean;
  errors: string[];
  warnings: string[];
  counts: { files: number; hunks: number; nodes: number; edges: number; tours: number };
}

export async function validateSummary(flowPath: string): Promise<ValidateSummary> {
  const checked: CheckedFlow = await checkFlow(flowPath);
  const files = [...checked.changes.values()].flat();
  const errors = checked.issues.filter((i) => i.severity === "error").map((i) => `${i.code}: ${i.message}`);
  return {
    file: checked.file,
    valid: errors.length === 0,
    errors,
    warnings: checked.issues.filter((i) => i.severity === "warning").map((i) => `${i.code}: ${i.message}`),
    counts: {
      files: files.length,
      hunks: files.reduce((sum, f) => sum + f.hunks.length, 0),
      nodes: checked.doc.nodes.length,
      edges: checked.doc.edges.length,
      tours: checked.doc.tours.length,
    },
  };
}
