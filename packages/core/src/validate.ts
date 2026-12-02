import type { ChangedFile } from "./diff";
import type { FlowDocument } from "./schema";

export type Severity = "error" | "warning";

export interface Issue {
  severity: Severity;
  code:
    | "duplicate-id"
    | "unknown-repo"
    | "file-not-changed"
    | "unknown-hunk"
    | "unknown-node"
    | "self-edge"
    | "uncovered"
    | "not-in-tour"
    | "stale"
    | "draft";
  message: string;
}

/**
 * Checks references and completeness of a flow against the actual changes.
 * `changes` holds the diff of every repo in the document, keyed by repo id.
 */
export function validateFlow(doc: FlowDocument, changes: ReadonlyMap<string, ChangedFile[]>): Issue[] {
  const issues: Issue[] = [];
  const error = (code: Issue["code"], message: string) => issues.push({ severity: "error", code, message });

  if (doc.status === "draft") {
    issues.push({
      severity: "warning",
      code: "draft",
      message: "Draft flow: nodes follow the diff, not the code flow. Curate it with the flow-compare skill and set status: curated.",
    });
  }

  reportDuplicates(doc.repos.map((r) => r.id), "repo", error);
  reportDuplicates(doc.nodes.map((n) => n.id), "node", error);
  reportDuplicates(doc.tours.map((t) => t.id), "tour", error);

  /** Hunk keys (`repo\0file\0hunk`, or `repo\0file\0` for files without hunks) that still need a node or ignore. */
  const uncovered = new Map<string, string>();
  for (const [repo, files] of changes) {
    for (const file of files) {
      if (file.hunks.length === 0) uncovered.set(key(repo, file.path, ""), `${repo}:${file.path}`);
      for (const hunk of file.hunks) uncovered.set(key(repo, file.path, hunk.id), `${repo}:${file.path} ${hunk.header}`);
    }
  }

  const cover = (owner: string, repo: string, path: string, hunks: string[] | undefined) => {
    const files = changes.get(repo);
    if (!files) {
      error("unknown-repo", `${owner} refers to unknown repo '${repo}'`);
      return;
    }
    const file = files.find((f) => f.path === path);
    if (!file) {
      error("file-not-changed", `${owner} refers to '${repo}:${path}', which is not changed between base and head`);
      return;
    }
    if (hunks === undefined) {
      uncovered.delete(key(repo, path, ""));
      for (const hunk of file.hunks) uncovered.delete(key(repo, path, hunk.id));
      return;
    }
    for (const id of hunks) {
      if (!file.hunks.some((h) => h.id === id)) {
        error("unknown-hunk", `${owner} refers to hunk '${id}' that does not exist in '${repo}:${path}'`);
      }
      uncovered.delete(key(repo, path, id));
    }
  };

  for (const node of doc.nodes) cover(`Node '${node.id}'`, node.repo, node.file, node.hunks);
  for (const ignored of doc.ignored) cover(`Ignored entry for '${ignored.file}'`, ignored.repo, ignored.file, ignored.hunks);

  for (const description of uncovered.values()) {
    error("uncovered", `Change ${description} is not part of any node or ignored entry`);
  }

  const nodeIds = new Set(doc.nodes.map((n) => n.id));
  for (const edge of doc.edges) {
    for (const end of [edge.from, edge.to]) {
      if (!nodeIds.has(end)) error("unknown-node", `Edge ${edge.from} -> ${edge.to} refers to unknown node '${end}'`);
    }
    if (edge.from === edge.to) error("self-edge", `Edge ${edge.from} -> ${edge.to} points to itself`);
  }

  const inTour = new Set<string>();
  for (const tour of doc.tours) {
    for (const step of tour.steps) {
      if (!nodeIds.has(step)) error("unknown-node", `Tour '${tour.id}' refers to unknown node '${step}'`);
      inTour.add(step);
    }
  }
  if (doc.tours.length > 0) {
    for (const node of doc.nodes) {
      if (!inTour.has(node.id)) {
        issues.push({ severity: "warning", code: "not-in-tour", message: `Node '${node.id}' is not part of any tour` });
      }
    }
  }

  return issues;
}

function key(repo: string, path: string, hunk: string): string {
  return `${repo}\0${path}\0${hunk}`;
}

function reportDuplicates(ids: string[], kind: string, error: (code: Issue["code"], message: string) => void): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) error("duplicate-id", `Duplicate ${kind} id '${id}'`);
    seen.add(id);
  }
}
