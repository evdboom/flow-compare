import { basename } from "node:path";
import * as vscode from "vscode";
import { registerCli } from "./cli";
import { GitContentProvider, HunkDecorations, openChange, openNode, openWorkingFile, scheme } from "./diff";
import { GraphPanel } from "./graph";
import { FlowSession } from "./session";
import { FlowTree, type Item } from "./tree";

export function activate(context: vscode.ExtensionContext): void {
  registerCli(context);
  const session = new FlowSession(context.workspaceState);
  const decorations = new HunkDecorations();
  const tree = new FlowTree(session);
  const view = vscode.window.createTreeView("flowCompare.flow", { treeDataProvider: tree, showCollapseAll: true });
  let openFocusedTreeItem = false;

  const report = (error: unknown) => void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
  const command = (id: string, run: (...args: any[]) => unknown) =>
    vscode.commands.registerCommand(id, async (...args: unknown[]) => {
      try {
        await run(...args);
      } catch (error) {
        report(error);
      }
    });

  const openStep = async (tourId: string, index: number) => {
    session.setPosition({ tourId, index });
    const node = session.currentNode();
    if (node) await openNode(session, decorations, node);
  };
  const revealCurrent = () => {
    const position = session.position;
    const item = position && tree.step(position.tourId, position.index);
    if (item && view.visible) void view.reveal(item, { select: true, focus: false });
  };
  const graph = new GraphPanel(context.extensionUri, session, (id, tourId, open) => {
    const index = session.flow?.doc.tours.find((t) => t.id === tourId)?.steps.indexOf(id) ?? -1;
    session.setPosition(tourId && index >= 0 ? { tourId, index } : undefined, id);
    revealCurrent();
    if (open) openNode(session, decorations, session.node(id)!).catch(report);
  });
  const openLooseNode = async (id: string) => {
    const node = session.node(id);
    if (node) {
      session.setPosition(undefined, id);
      await openNode(session, decorations, node);
    }
  };
  const setReviewed = async (reviewed: boolean, item?: Item) => {
    if (item) return tree.setReviewed(item, reviewed);
    const node = session.currentNode();
    if (!node) throw new Error("Select a tour step, or use a node's review action.");
    await session.setReviewed(node, reviewed, session.position?.tourId);
  };
  /** A list item's node, or the current step when run from the Command Palette or a keybinding. */
  const targetNode = (item?: Item) => {
    const node = item ? tree.nodeOf(item) : session.currentNode();
    if (!node) throw new Error("Select a tour step or node first.");
    return node;
  };

  const loadFile = async (file: string) => {
    await session.load(file);
    view.title = basename(file, ".flow.yaml");
    const errors = session.flow!.issues.filter((i) => i.severity === "error").length;
    if (errors > 0) void vscode.window.showWarningMessage(`Flow has ${errors} validation error(s); see Problems in the Flow view.`);
  };

  context.subscriptions.push(
    session,
    decorations,
    view,
    graph,
    vscode.workspace.registerTextDocumentContentProvider(scheme, new GitContentProvider(session)),
    command("flowCompare.openFlow", async (uri?: vscode.Uri) => {
      let file = uri?.fsPath ?? (vscode.window.activeTextEditor?.document.fileName.endsWith(".flow.yaml") ? vscode.window.activeTextEditor.document.fileName : undefined);
      if (!file) {
        const found = await vscode.workspace.findFiles("**/*.flow.yaml", "**/node_modules/**", 50);
        file =
          found.length > 0
            ? (await vscode.window.showQuickPick(found.map((f) => ({ label: vscode.workspace.asRelativePath(f), uri: f })), { placeHolder: "Select a flow document" }))?.uri.fsPath
            : (await vscode.window.showOpenDialog({ filters: { "Flow document": ["yaml"] }, canSelectMany: false }))?.[0]?.fsPath;
      }
      if (!file) return;
      await loadFile(file);
      graph.show();
    }),
    command("flowCompare.reload", () => session.reload()),
    command("flowCompare.showGraph", () => graph.show()),
    command("flowCompare.selectNode", async (item: Item) => {
      const open = tree.activateNode(item);
      graph.show(true);
      if (open || openFocusedTreeItem) await openNode(session, decorations, session.currentNode()!);
    }),
    command("flowCompare.openSelectedDiff", async () => {
      openFocusedTreeItem = true;
      try {
        await vscode.commands.executeCommand("list.select");
      } finally {
        openFocusedTreeItem = false;
      }
    }),
    command("flowCompare.openStep", async (tourId: string, index: number) => openStep(tourId, index)),
    command("flowCompare.openNode", openLooseNode),
    command("flowCompare.openIgnored", async (index: number) => {
      const entry = session.flow?.doc.ignored[index];
      if (entry) await openChange(session, decorations, { ...entry, title: "Ignored", hover: new vscode.MarkdownString(entry.reason) });
    }),
    command("flowCompare.next", async () => {
      const node = session.move(1);
      if (!node) return void vscode.window.showInformationMessage("End of the tour.");
      await openNode(session, decorations, node);
      revealCurrent();
    }),
    command("flowCompare.previous", async () => {
      const node = session.move(-1);
      if (!node) return void vscode.window.showInformationMessage("Start of the tour.");
      await openNode(session, decorations, node);
      revealCurrent();
    }),
    command("flowCompare.toggleViewed", async () => {
      const node = session.currentNode();
      if (!node) throw new Error("Select a tour step, or use a node's review action.");
      await session.toggleReviewed(node, session.position?.tourId);
    }),
    command("flowCompare.markReviewed", (item?: Item) => setReviewed(true, item)),
    command("flowCompare.clearReviewed", (item?: Item) => setReviewed(false, item)),
    command("flowCompare.openDiff", async (item?: Item) => {
      // Like a double-click: the item becomes the current position before its diff opens.
      const node = item ? tree.select(item) : targetNode();
      graph.show(true);
      await openNode(session, decorations, node);
    }),
    command("flowCompare.openWorkingFile", (item?: Item) => openWorkingFile(session, targetNode(item))),
  );
}

export function deactivate(): void {}
