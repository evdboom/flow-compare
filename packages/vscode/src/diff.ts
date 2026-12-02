import * as vscode from "vscode";
import { showFile, type FlowNode } from "@flow-compare/core";
import type { FlowSession } from "./session";

export const scheme = "flow-compare";

/** Serves file content at a pinned commit; an empty sha stands for the missing side of an added or deleted file. */
export class GitContentProvider implements vscode.TextDocumentContentProvider {
  constructor(private readonly session: FlowSession) {}

  provideTextDocumentContent(uri: vscode.Uri): Promise<string> | string {
    const query = new URLSearchParams(uri.query);
    const repo = query.get("repo") ?? "";
    const sha = query.get("sha") ?? "";
    if (sha === "") return "";
    if (!this.session.isKnownRepoDir(repo)) throw new Error(`Repository '${repo}' is not part of the loaded flow`);
    return showFile(repo, sha, uri.path.slice(1));
  }
}

function contentUri(repoDir: string, sha: string, path: string): vscode.Uri {
  return vscode.Uri.from({ scheme, path: `/${path}`, query: new URLSearchParams({ repo: repoDir, sha }).toString() });
}

/** Highlights the hunks of the opened node and shows its remark on hover; reapplied when the editor is shown again. */
export class HunkDecorations implements vscode.Disposable {
  private readonly type = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderWidth: "0 0 0 3px",
    borderStyle: "solid",
    borderColor: new vscode.ThemeColor("focusBorder"),
    overviewRulerColor: new vscode.ThemeColor("focusBorder"),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
  private readonly byUri = new Map<string, vscode.DecorationOptions[]>();
  private readonly subscription = vscode.window.onDidChangeVisibleTextEditors((editors) => editors.forEach((e) => this.apply(e)));

  set(uri: vscode.Uri, options: vscode.DecorationOptions[]): void {
    this.byUri.set(uri.toString(), options);
    vscode.window.visibleTextEditors.forEach((e) => this.apply(e));
  }

  private apply(editor: vscode.TextEditor): void {
    const options = this.byUri.get(editor.document.uri.toString());
    if (options) editor.setDecorations(this.type, options);
  }

  dispose(): void {
    this.subscription.dispose();
    this.type.dispose();
  }
}

export async function openChange(
  session: FlowSession,
  decorations: HunkDecorations,
  target: { repo: string; file: string; hunks?: string[]; title: string; hover: vscode.MarkdownString },
): Promise<void> {
  const change = session.change(target.repo, target.file, target.hunks);
  if (!change) {
    void vscode.window.showErrorMessage(`'${target.repo}:${target.file}' is not changed at the pinned SHAs. Run validate on the flow.`);
    return;
  }
  const { file, hunks, repoDir } = change;
  const left = contentUri(repoDir, file.status === "added" ? "" : change.baseSha, file.oldPath ?? file.path);
  const right = contentUri(repoDir, file.status === "deleted" ? "" : change.headSha, file.path);
  // Deleted files only have a base side; every other change is highlighted on the head side.
  const deleted = file.status === "deleted";
  const ranges = hunks.map((h) => {
    const start = Math.max((deleted ? h.oldStart : h.newStart) - 1, 0);
    const length = Math.max(deleted ? h.oldLines : h.newLines, 1);
    return new vscode.Range(start, 0, start + length - 1, 0);
  });
  decorations.set(deleted ? left : right, ranges.map((range) => ({ range, hoverMessage: target.hover })));
  await vscode.commands.executeCommand("vscode.diff", left, right, `${target.title} (${file.path})`, {
    preview: false,
    viewColumn: vscode.ViewColumn.One,
    selection: ranges[0] ? new vscode.Range(ranges[0].start, ranges[0].start) : undefined,
  });
}

export function nodeHover(session: FlowSession, node: FlowNode): vscode.MarkdownString {
  const edges = session.flow?.doc.edges ?? [];
  const lines = [`**${node.label ?? node.id}**`, "", node.remark];
  for (const e of edges.filter((e) => e.from === node.id)) lines.push("", `→ *${e.kind}* **${e.to}**: ${e.remark}`);
  for (const e of edges.filter((e) => e.to === node.id)) lines.push("", `← *${e.kind}* **${e.from}**: ${e.remark}`);
  const markdown = new vscode.MarkdownString(lines.join("\n"));
  markdown.supportHtml = false;
  return markdown;
}

export function openNode(session: FlowSession, decorations: HunkDecorations, node: FlowNode): Promise<void> {
  return openChange(session, decorations, {
    repo: node.repo,
    file: node.file,
    hunks: node.hunks,
    title: node.label ?? node.id,
    hover: nodeHover(session, node),
  });
}
