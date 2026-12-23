import { basename, dirname } from "node:path/posix";
import * as vscode from "vscode";
import type { FlowNode, FlowTour, Issue } from "@flow-compare/core";
import { nodeHover } from "./diff";
import { classificationLabels, markCore } from "./classification";
import type { FlowSession } from "./session";

const localChangesText = "Changed locally: the file in the local clone differs from the flow's head commit.";

export type Item =
  | { kind: "tour"; tour: FlowTour }
  | { kind: "step"; tour: FlowTour; index: number; node: FlowNode }
  | { kind: "group"; id: "loose" | "ignored" | "issues"; label: string }
  | { kind: "node"; node: FlowNode }
  | { kind: "ignored"; index: number }
  | { kind: "issue"; issue: Issue };

export class FlowTree implements vscode.TreeDataProvider<Item> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private items = new Map<string, Item>();
  private lastActivation: { id: string; time: number } | undefined;

  constructor(private readonly session: FlowSession) {
    session.onDidChange((reason) => {
      if (reason === "selection") return;
      this.lastActivation = undefined;
      this.items.clear();
      this.changed.fire();
    });
  }

  activateNode(item: Item): boolean {
    const node = this.select(item);
    const id = item.kind === "step" ? `step:${item.tour.id}:${item.index}` : `node:${node.id}`;
    const time = Date.now();
    const open = this.lastActivation?.id === id && time - this.lastActivation.time < 500;
    this.lastActivation = open ? undefined : { id, time };
    return open;
  }

  /** Makes a step or node the current position, as clicking it does, and returns its node. */
  select(item: Item): FlowNode {
    const node = this.nodeOf(item);
    this.session.setPosition(item.kind === "step" ? { tourId: item.tour.id, index: item.index } : undefined, node.id);
    return node;
  }

  nodeOf(item: Item): FlowNode {
    if (item.kind !== "step" && item.kind !== "node") throw new Error("Select a review step or node.");
    return item.node;
  }

  /** Same instance for the same id, so `TreeView.reveal` can find the item. */
  private item(id: string, create: () => Item): Item {
    let item = this.items.get(id);
    if (!item) this.items.set(id, (item = create()));
    return item;
  }

  step(tourId: string, index: number): Item | undefined {
    const tour = this.session.flow?.doc.tours.find((t) => t.id === tourId);
    const node = tour && this.session.node(tour.steps[index]);
    return tour && node ? this.item(`step:${tour.id}:${index}`, () => ({ kind: "step", tour, index, node })) : undefined;
  }

  getChildren(parent?: Item): Item[] {
    const flow = this.session.flow;
    if (!flow) return [];
    const { doc, issues } = flow;
    const ignored = doc.ignored
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => !doc.nodes.some((node) => node.repo === entry.repo && node.file === entry.file));
    if (!parent) {
      const roots: Item[] = [];
      if (issues.length > 0) roots.push(this.item("group:issues", () => ({ kind: "group", id: "issues", label: `Problems (${issues.length})` })));
      for (const tour of doc.tours) roots.push(this.item(`tour:${tour.id}`, () => ({ kind: "tour", tour })));
      const inTour = new Set(doc.tours.flatMap((t) => t.steps));
      const loose = doc.nodes.filter((n) => !inTour.has(n.id));
      if (loose.length > 0) {
        const label = doc.tours.length > 0 ? `Not in a tour (${loose.length})` : `Nodes (${loose.length})`;
        roots.push(this.item("group:loose", () => ({ kind: "group", id: "loose", label })));
      }
      if (ignored.length > 0) roots.push(this.item("group:ignored", () => ({ kind: "group", id: "ignored", label: `Ignored (${ignored.length})` })));
      return roots;
    }
    switch (parent.kind) {
      case "tour":
        return parent.tour.steps.map((_, i) => this.step(parent.tour.id, i)).filter((s): s is Item => !!s);
      case "group":
        if (parent.id === "issues") return issues.map((issue, i) => this.item(`issue:${i}`, () => ({ kind: "issue", issue })));
        if (parent.id === "ignored") return ignored.map(({ index }) => this.item(`ignored:${index}`, () => ({ kind: "ignored", index })));
        {
          const inTour = new Set(doc.tours.flatMap((t) => t.steps));
          return doc.nodes.filter((n) => !inTour.has(n.id)).map((node) => this.item(`node:${node.id}`, () => ({ kind: "node", node })));
        }
      default:
        return [];
    }
  }

  getParent(item: Item): Item | undefined {
    return item.kind === "step" ? this.item(`tour:${item.tour.id}`, () => ({ kind: "tour", tour: item.tour })) : undefined;
  }

  getTreeItem(item: Item): vscode.TreeItem {
    switch (item.kind) {
      case "tour": {
        const t = new vscode.TreeItem(item.tour.title, vscode.TreeItemCollapsibleState.Expanded);
        t.id = `tour:${item.tour.id}`;
        t.tooltip = item.tour.description;
        const reviewed = item.tour.steps.filter((s) => {
          const node = this.session.node(s);
          return node && this.session.reviewState(node, item.tour.id) === "Reviewed here";
        }).length;
        t.description = `${reviewed}/${item.tour.steps.length} reviewed here`;
        return t;
      }
      case "step":
      case "node": {
        const node = item.node;
        const classification = node.classification && classificationLabels[node.classification];
        const name = markCore(node, node.label ?? basename(node.file));
        const label = item.kind === "step" ? `${item.index + 1}. ${name}` : name;
        const t = new vscode.TreeItem(label);
        t.id = item.kind === "step" ? `step:${item.tour.id}:${item.index}` : `node:${node.id}`;
        const review = this.session.reviewState(node, item.kind === "step" ? item.tour.id : undefined);
        const reviewedIn = this.session.reviewedIn(node);
        const local = this.session.hasLocalChanges(node) ? "Changed locally" : undefined;
        t.description = [review, local, `${node.repo}:${dirname(node.file)}`].filter(Boolean).join(" | ");
        t.tooltip = nodeHover(this.session, node).appendText(`\n\n${review}${reviewedIn.length > 0 ? `\nReviewed in: ${reviewedIn.join(", ")}` : ""}${local ? `\n${localChangesText}` : ""}`);
        t.iconPath = new vscode.ThemeIcon(review === "Reviewed here" ? "check" : review === "Reviewed elsewhere" ? "history" : "circle-outline");
        t.contextValue = review === "Reviewed here" ? "reviewedHere" : "reviewPending";
        t.accessibilityInformation = { label: `${label}: ${[classification, review, local].filter(Boolean).join(", ")}` };
        t.command = { command: "flowCompare.selectNode", title: "Select", arguments: [item] };
        return t;
      }
      case "group": {
        const t = new vscode.TreeItem(item.label, item.id === "issues" ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
        t.id = `group:${item.id}`;
        if (item.id === "issues") t.iconPath = new vscode.ThemeIcon("warning");
        return t;
      }
      case "ignored": {
        const entry = this.session.flow!.doc.ignored[item.index];
        const t = new vscode.TreeItem(basename(entry.file));
        t.description = entry.reason;
        t.tooltip = `${entry.repo}:${entry.file}\n${entry.reason}`;
        t.command = { command: "flowCompare.openIgnored", title: "Open", arguments: [item.index] };
        return t;
      }
      case "issue": {
        const t = new vscode.TreeItem(item.issue.message);
        t.tooltip = item.issue.message;
        t.description = item.issue.code;
        t.iconPath = new vscode.ThemeIcon(item.issue.severity === "error" ? "error" : "warning");
        return t;
      }
    }
  }

  async setReviewed(item: Item, reviewed: boolean): Promise<void> {
    if (item.kind !== "step" && item.kind !== "node") throw new Error("Select a review step or node.");
    await this.session.setReviewed(item.node, reviewed, item.kind === "step" ? item.tour.id : undefined);
  }
}
