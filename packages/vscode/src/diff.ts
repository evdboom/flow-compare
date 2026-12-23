import { join } from "node:path";
import * as vscode from "vscode";
import { showFile, workingTopLevel, type FlowNode, type Hunk } from "@flow-compare/core";
import type { FlowSession } from "./session";
import { classificationLabels } from "./classification";
import { chooseDiffGroup, type DiffPlacement } from "./placement";

export const scheme = "flow-compare";

/** Last non-zero width of the graph webview, as reported by the graph panel. */
export const graphLayout: { width?: number } = {};

function diffViewColumn(): vscode.ViewColumn {
  const groups = vscode.window.tabGroups;
  const hasGraph = (group: vscode.TabGroup) => group.tabs.some((tab) =>
    tab.input instanceof vscode.TabInputWebview &&
    (tab.input.viewType === "flowCompare.graph" || tab.input.viewType === "mainThreadWebview-flowCompare.graph"));
  const other = groups.all.find((group) => !hasGraph(group) && group.tabs.some((tab) =>
    tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.scheme === scheme))
    ?? groups.all.find((group) => !hasGraph(group));
  const config = vscode.workspace.getConfiguration("flowCompare");
  const choice = chooseDiffGroup({
    mode: config.get<DiffPlacement>("diffPlacement", "auto"),
    activeHasGraph: hasGraph(groups.activeTabGroup),
    hasOtherGroup: !!other,
    graphWidth: graphLayout.width,
    splitMinWidth: config.get<number>("splitMinWidth", 1400),
  });
  if (choice === "other" && other) return other.viewColumn;
  return choice === "beside" ? vscode.ViewColumn.Beside : groups.activeTabGroup.viewColumn;
}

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

function hunkRange(hunk: Hunk, deleted: boolean): vscode.Range {
  const start = Math.max((deleted ? hunk.oldStart : hunk.newStart) - 1, 0);
  const length = Math.max(deleted ? hunk.oldLines : hunk.newLines, 1);
  return new vscode.Range(start, 0, start + length - 1, 0);
}

/** Keeps node remarks and ignored-hunk reasons visible when a diff editor is shown again. */
export class HunkDecorations implements vscode.Disposable {
  private readonly type = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderWidth: "0 0 0 3px",
    borderStyle: "solid",
    borderColor: new vscode.ThemeColor("focusBorder"),
    overviewRulerColor: new vscode.ThemeColor("focusBorder"),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
  private readonly ignoredType = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderWidth: "0 0 0 3px",
    borderStyle: "dotted",
    borderColor: new vscode.ThemeColor("descriptionForeground"),
  });
  private readonly byUri = new Map<string, { selected: vscode.DecorationOptions[]; ignored: vscode.DecorationOptions[] }>();
  private readonly subscription = vscode.window.onDidChangeVisibleTextEditors((editors) => editors.forEach((e) => this.apply(e)));

  set(uri: vscode.Uri, options: vscode.DecorationOptions[], ignored: vscode.DecorationOptions[] = []): void {
    this.byUri.set(uri.toString(), { selected: options, ignored });
    vscode.window.visibleTextEditors.forEach((e) => this.apply(e));
  }

  private apply(editor: vscode.TextEditor): void {
    const options = this.byUri.get(editor.document.uri.toString());
    if (options) {
      editor.setDecorations(this.ignoredType, options.ignored);
      editor.setDecorations(this.type, options.selected);
    }
  }

  dispose(): void {
    this.subscription.dispose();
    this.type.dispose();
    this.ignoredType.dispose();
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
  const ranges = hunks.map((h) => hunkRange(h, deleted));
  const ignored = session.flow!.doc.ignored.filter((entry) => entry.repo === target.repo && entry.file === target.file);
  const ignoredOptions = file.hunks.flatMap((hunk) => {
    const entries = ignored.filter((entry) => !entry.hunks || entry.hunks.includes(hunk.id));
    if (entries.length === 0) return [];
    const hover = new vscode.MarkdownString();
    for (const entry of entries) hover.appendMarkdown("\n\n**Ignored:** ").appendText(entry.reason);
    return [{ range: hunkRange(hunk, deleted), hoverMessage: hover }];
  });
  decorations.set(deleted ? left : right, ranges.map((range) => ({ range, hoverMessage: target.hover })), ignoredOptions);
  await vscode.commands.executeCommand("vscode.diff", left, right, `${target.title} (${file.path})`, {
    preview: true,
    viewColumn: diffViewColumn(),
    selection: ranges[0] ? new vscode.Range(ranges[0].start, ranges[0].start) : undefined,
  });
}

export function nodeHover(session: FlowSession, node: FlowNode): vscode.MarkdownString {
  const edges = session.flow?.doc.edges ?? [];
  const lines = [`**${node.label ?? node.id}**`, "", node.remark];
  if (node.classification) lines.push("", `Classification: **${classificationLabels[node.classification]}**`);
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

/** Opens the node's file as it is now in the local clone, so the reviewer can edit it. */
export async function openWorkingFile(session: FlowSession, node: FlowNode): Promise<void> {
  const dir = session.repoDir(node.repo);
  if (!dir) throw new Error(`Repo '${node.repo}' is not part of the loaded flow.`);
  // Flow paths are relative to the git top level, which can be above the configured clone path.
  const uri = vscode.Uri.file(join(await workingTopLevel(dir), node.file));
  try {
    await vscode.workspace.fs.stat(uri);
  } catch {
    throw new Error(`'${node.repo}:${node.file}' does not exist in the local clone. Open its diff to see the pinned version.`);
  }
  await vscode.commands.executeCommand("vscode.open", uri, { viewColumn: diffViewColumn() });
}
