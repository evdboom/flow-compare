import { basename, dirname } from "node:path/posix";
import * as vscode from "vscode";
import type { FlowNode, FlowTour, Issue } from "@flow-compare/core";
import { nodeHover } from "./diff";
import type { FlowSession } from "./session";

type Item =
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

  constructor(private readonly session: FlowSession) {
    session.onDidChange(() => {
      this.items.clear();
      this.changed.fire();
    });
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
      if (doc.ignored.length > 0) roots.push(this.item("group:ignored", () => ({ kind: "group", id: "ignored", label: `Ignored (${doc.ignored.length})` })));
      return roots;
    }
    switch (parent.kind) {
      case "tour":
        return parent.tour.steps.map((_, i) => this.step(parent.tour.id, i)).filter((s): s is Item => !!s);
      case "group":
        if (parent.id === "issues") return issues.map((issue, i) => this.item(`issue:${i}`, () => ({ kind: "issue", issue })));
        if (parent.id === "ignored") return doc.ignored.map((_, index) => this.item(`ignored:${index}`, () => ({ kind: "ignored", index })));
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
        const viewed = item.tour.steps.filter((s) => {
          const node = this.session.node(s);
          return node && this.session.isViewed(node);
        }).length;
        t.description = `${viewed}/${item.tour.steps.length} viewed`;
        return t;
      }
      case "step":
      case "node": {
        const node = item.node;
        const label = item.kind === "step" ? `${item.index + 1}. ${node.label ?? basename(node.file)}` : node.label ?? basename(node.file);
        const t = new vscode.TreeItem(label);
        t.id = item.kind === "step" ? `step:${item.tour.id}:${item.index}` : `node:${node.id}`;
        t.description = `${node.repo}:${dirname(node.file)}`;
        t.tooltip = nodeHover(this.session, node);
        t.checkboxState = this.session.isViewed(node) ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked;
        t.command =
          item.kind === "step"
            ? { command: "flowCompare.openStep", title: "Open", arguments: [item.tour.id, item.index] }
            : { command: "flowCompare.openNode", title: "Open", arguments: [node.id] };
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

  /** Persists checkbox clicks as viewed state. */
  async onCheckboxChanged(event: vscode.TreeCheckboxChangeEvent<Item>): Promise<void> {
    for (const [item, state] of event.items) {
      if (item.kind === "step" || item.kind === "node") await this.session.setViewed(item.node, state === vscode.TreeItemCheckboxState.Checked);
    }
  }
}
