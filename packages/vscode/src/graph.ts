import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { NodeClassification } from "@flow-compare/core";
import { graphLayout, openWorkingFile } from "./diff";
import type { FlowSession, ReviewState } from "./session";

export interface GraphState {
  flowRevision: number;
  title: string;
  multiRepo: boolean;
  nodes: { id: string; repo: string; label: string; file: string; remark: string; classification?: NodeClassification; reviewStates: Record<string, ReviewState>; reviewedIn: string[]; localChanges: boolean }[];
  edges: { from: string; to: string; kind: string; remark: string }[];
  tours: { id: string; title: string; steps: string[] }[];
  current?: { tourId: string; index: number };
  selectedNode?: string;
  focusSelection?: boolean;
}

export type GraphMessage =
  | { type: "ready" }
  | { type: "select" | "open"; id: string; tourId?: string }
  | { type: "review"; id: string; tourId?: string; reviewed: boolean; flowRevision: number }
  | { type: "openFile"; id: string; flowRevision: number }
  | { type: "width"; width: number };

export function graphState(session: FlowSession): GraphState | undefined {
  const flow = session.flow;
  if (!flow) return undefined;
  const { doc } = flow;
  return {
    flowRevision: session.flowRevision,
    title: doc.title,
    multiRepo: doc.repos.length > 1,
    nodes: doc.nodes.map((n) => {
      const reviewStates: Record<string, ReviewState> = Object.create(null);
      reviewStates[""] = session.reviewState(n);
      for (const tour of doc.tours) {
        reviewStates[tour.id] = tour.steps.includes(n.id) ? session.reviewState(n, tour.id) : reviewStates[""];
      }
      return {
        id: n.id,
        repo: n.repo,
        label: n.label ?? n.file.split("/").pop()!,
        file: `${n.repo}:${n.file}`,
        remark: n.remark,
        classification: n.classification,
        reviewStates,
        reviewedIn: session.reviewedIn(n),
        localChanges: session.hasLocalChanges(n),
      };
    }),
    edges: doc.edges.map((e) => ({ from: e.from, to: e.to, kind: e.kind, remark: e.remark })),
    tours: doc.tours.map((t) => ({ id: t.id, title: t.title, steps: t.steps })),
    current: session.position,
    selectedNode: session.currentNode()?.id,
  };
}

export class GraphPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private readonly subscription: vscode.Disposable;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly session: FlowSession,
    private readonly select: (id: string, tourId: string | undefined, open: boolean) => void,
  ) {
    this.subscription = session.onDidChange(() => this.post());
  }

  show(focusSelection = false): void {
    if (this.panel) {
      this.panel.reveal(this.panel.viewColumn, true);
      if (focusSelection) this.post(true);
      return;
    }
    const dist = vscode.Uri.joinPath(this.extensionUri, "dist");
    this.panel = vscode.window.createWebviewPanel("flowCompare.graph", "Flow graph", { viewColumn: vscode.ViewColumn.Active, preserveFocus: true }, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [dist],
    });
    const nonce = randomBytes(16).toString("base64");
    const script = this.panel.webview.asWebviewUri(vscode.Uri.joinPath(dist, "graph.js"));
    this.panel.webview.html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}' ${this.panel.webview.cspSource}; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
  body { margin: 0; padding: 0; height: 100vh; display: flex; flex-direction: column; color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
  header { display: flex; gap: 8px; align-items: center; padding: 6px 8px; border-bottom: 1px solid var(--vscode-panel-border); }
  header h1 { font-size: 1em; margin: 0; flex: 1; }
  .legend { color: var(--vscode-descriptionForeground); }
  select, button { background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); border: 1px solid var(--vscode-dropdown-border); padding: 2px 4px; }
  main { flex: 1; display: flex; min-height: 0; }
  #graph { flex: 1; }
  #details { width: 32%; min-width: 220px; overflow: auto; padding: 8px; border-left: 1px solid var(--vscode-panel-border); white-space: pre-wrap; }
  #details h2 { font-size: 1em; margin: 0 0 4px; }
  #details .file { opacity: .7; word-break: break-all; }
  #details .edge { margin-top: 8px; }
  #details .kind { font-style: italic; opacity: .8; }
  #details .local { color: var(--vscode-gitDecoration-modifiedResourceForeground); }
  [hidden] { display: none !important; }
  #menu { position: fixed; z-index: 10; min-width: 160px; padding: 4px 0; background: var(--vscode-menu-background); color: var(--vscode-menu-foreground); border: 1px solid var(--vscode-menu-border, var(--vscode-panel-border)); box-shadow: 0 2px 8px var(--vscode-widget-shadow); }
  #menu button { display: block; width: 100%; padding: 4px 16px; text-align: left; background: none; border: none; color: inherit; font: inherit; cursor: pointer; }
  #menu button:hover, #menu button:focus { background: var(--vscode-menu-selectionBackground); color: var(--vscode-menu-selectionForeground); outline: none; }
</style></head>
<body>
<header><h1 id="title"></h1><span class="legend">★ Core change · ✎ Changed locally</span><select id="tour"></select><button id="layout" title="Toggle layout direction">⇅</button></header>
<main><div id="graph"></div><div id="details">Click a node or edge to select it. Double-click a node to open its diff. Right-click a node for review and file actions. Click elsewhere in the graph to clear the selection, then hover a node or edge to preview its details.</div></main>
<div id="menu" role="menu" hidden></div>
<script nonce="${nonce}" src="${script}"></script>
</body></html>`;
    this.panel.webview.onDidReceiveMessage(async (message: GraphMessage) => {
      if (message.type === "ready") this.post();
      else if (message.type === "width") {
        if (typeof message.width === "number" && message.width > 0) graphLayout.width = message.width;
      }
      else if ((message.type === "select" || message.type === "open") && typeof message.id === "string" && this.session.node(message.id)) {
        this.select(message.id, message.tourId, message.type === "open");
      }
      else if ((message.type === "review" || message.type === "openFile") && typeof message.id === "string") {
        try {
          // A menu opened before a reload or flow switch may refer to a node that now means something else.
          if (message.flowRevision !== this.session.flowRevision) {
            throw new Error("The flow changed before the action was applied. Open the node's menu again.");
          }
          const node = this.session.node(message.id);
          if (!node) throw new Error("The node is no longer in the loaded flow.");
          if (message.type === "openFile") return await openWorkingFile(this.session, node);
          const tour = this.session.flow?.doc.tours.find((t) => t.id === message.tourId);
          const tourId = tour && !tour.steps.includes(node.id) ? undefined : message.tourId;
          await this.session.setReviewed(node, message.reviewed === true, tourId);
        } catch (error) {
          void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
        }
      }
    });
    this.panel.onDidDispose(() => (this.panel = undefined));
  }

  private post(focusSelection = false): void {
    if (!this.panel) return;
    const state = graphState(this.session);
    if (state) void this.panel.webview.postMessage({ ...state, focusSelection });
  }

  dispose(): void {
    this.subscription.dispose();
    this.panel?.dispose();
  }
}
