import * as assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { HunkDecorations, nodeHover, openNode, openWorkingFile } from "../src/diff";
import { graphState, type GraphState } from "../src/graph";
import { FlowSession } from "../src/session";
import { FlowTree, type Item } from "../src/tree";

async function waitFor<T>(read: () => T | undefined, message: string): Promise<T> {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(message);
}

class MemoryState implements vscode.Memento {
  private readonly values = new Map<string, unknown>();

  keys(): readonly string[] {
    return [...this.values.keys()];
  }

  get<T>(key: string): T | undefined;
  get<T>(key: string, defaultValue: T): T;
  get<T>(key: string, defaultValue?: T): T | undefined {
    return (this.values.has(key) ? this.values.get(key) : defaultValue) as T | undefined;
  }

  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) this.values.delete(key);
    else this.values.set(key, value);
  }
}

async function testReviewStates(file: string, otherFile: string): Promise<void> {
  const state = new MemoryState();
  const session = new FlowSession(state);
  const reopened = new FlowSession(state);
  try {
    await session.load(file);
    const tree = new FlowTree(session);
    const first = tree.step("ui-to-db", 1);
    const second = tree.step("logic-context", 0);
    const logic = session.node("logic");
    const controller = session.node("ctrl");
    assert.ok(first && second && logic && controller);
    assert.equal(session.reviewState(logic, "ui-to-db"), "Not reviewed");
    const pending = tree.getTreeItem(first);
    assert.ok(pending.iconPath instanceof vscode.ThemeIcon);
    assert.equal(pending.iconPath.id, "circle-outline");
    assert.equal(pending.checkboxState, undefined);

    // The clicked row's tour, not the active controller step, owns the review.
    await tree.setReviewed(first, true);
    assert.equal(session.reviewState(controller, "ui-to-db"), "Not reviewed");
    assert.equal(session.reviewState(logic, "ui-to-db"), "Reviewed here");
    assert.equal(session.reviewState(logic, "logic-context"), "Reviewed elsewhere");
    assert.equal(session.reviewState({ ...logic, id: "another-node" }, "logic-context"), "Reviewed elsewhere");
    const elsewhere = tree.getTreeItem(second);
    assert.ok(elsewhere.iconPath instanceof vscode.ThemeIcon);
    assert.equal(elsewhere.iconPath.id, "history");
    assert.ok(elsewhere.tooltip instanceof vscode.MarkdownString);
    assert.match(elsewhere.tooltip.value.replace(/&nbsp;/g, " "), /Reviewed in: UI to DB/);
    const secondTour = tree.getParent(second);
    assert.ok(secondTour);
    assert.equal(tree.getTreeItem(secondTour).description, "0/1 reviewed here");

    await reopened.load(file);
    assert.equal(reopened.reviewState(logic, "ui-to-db"), "Reviewed here", "review survives reopening");
    await reopened.load(otherFile);
    assert.equal(reopened.reviewState(logic, "ui-to-db"), "Not reviewed", "separate documents do not share progress");

    await session.toggleReviewed(logic, "logic-context");
    assert.equal(session.reviewState(logic, "logic-context"), "Reviewed here");
    await session.toggleReviewed(logic, "logic-context");
    assert.equal(session.reviewState(logic, "logic-context"), "Reviewed elsewhere", "toggling preserves the other tour's review");
    assert.equal(session.reviewState(logic, "ui-to-db"), "Reviewed here");

    await session.toggleReviewed(controller);
    assert.equal(graphState(session)?.nodes.find((n) => n.id === controller.id)?.reviewStates["logic-context"], "Reviewed here");
    await session.toggleReviewed(controller);
    assert.equal(session.reviewState(controller), "Not reviewed");

    await tree.setReviewed(second, true);
    await tree.setReviewed(first, false);
    assert.equal(session.reviewState(logic, "ui-to-db"), "Reviewed elsewhere");
    assert.equal(session.reviewState(logic, "logic-context"), "Reviewed here");
    const reviewed = tree.getTreeItem(second);
    assert.ok(reviewed.iconPath instanceof vscode.ThemeIcon);
    assert.equal(reviewed.iconPath.id, "check");
    assert.equal(reviewed.contextValue, "reviewedHere");
    assert.equal(tree.getTreeItem(secondTour).description, "1/1 reviewed here");

    const change = session.change(logic.repo, logic.file, logic.hunks);
    assert.ok(change && change.hunks.length === 2);
    const originalId = change.hunks[0].id;
    change.hunks[0].id = "changed-content";
    assert.equal(session.reviewState(logic, "logic-context"), "Not reviewed", "changed hunks invalidate review");
    change.hunks[0].id = originalId;
    await tree.setReviewed(second, false);
    assert.equal(session.reviewState(logic, "ui-to-db"), "Not reviewed");

    const firstHunk = { ...logic, hunks: [change.hunks[0].id] };
    const secondHunk = { ...logic, hunks: [change.hunks[1].id] };
    await session.setReviewed(firstHunk, true);
    assert.equal(session.reviewState(firstHunk), "Reviewed here");
    assert.equal(session.reviewState(secondHunk), "Not reviewed", "other hunks in the same file remain unreviewed");
    assert.equal(session.reviewState(logic), "Not reviewed", "a partial review is not a whole-file review");
    await session.setReviewed(firstHunk, false);
    await assert.rejects(session.setReviewed({ ...logic, hunks: ["missing-hunk"] }, true), /changes are missing/);
    await assert.rejects(session.setReviewed(controller, true, "logic-context"), /not part of this tour/);

    const legacy = `${logic.id}|${logic.repo}|${logic.file}|${change.hunks.map((h) => h.id).join(",")}`;
    await state.update(`flowCompare.viewed:${session.flow!.file}`, [legacy]);
    assert.equal(session.reviewState(logic, "ui-to-db"), "Reviewed elsewhere");
    assert.equal(session.reviewState(logic, "logic-context"), "Reviewed elsewhere");
    assert.deepEqual(session.reviewedIn(logic), ["Earlier review (tour not recorded)"]);
    await tree.setReviewed(first, true);
    await tree.setReviewed(first, false);
    assert.equal(session.reviewState(logic, "ui-to-db"), "Reviewed elsewhere", "clearing this tour preserves earlier review history");
    console.log("Tour review state tests passed.");
  } finally {
    session.dispose();
    reopened.dispose();
  }
}

async function testInvalidReviewSelection(file: string): Promise<void> {
  const state = new MemoryState();
  const session = new FlowSession(state);
  try {
    await session.load(file);
    const node = session.node("logic");
    assert.ok(node);
    const change = session.change(node.repo, node.file, undefined);
    assert.ok(change);
    const hunk = change.hunks[0].id;
    node.hunks = [hunk];
    await session.setReviewed(node, true, "ui-to-db");
    assert.equal(session.reviewState(node, "ui-to-db"), "Reviewed here");
    node.hunks.push("stale-hunk");
    assert.equal(session.reviewState(node, "ui-to-db"), "Not reviewed");
    assert.deepEqual(session.reviewedIn(node), []);
    const tree = new FlowTree(session);
    const step = tree.step("ui-to-db", 1);
    const tour = step && tree.getParent(step);
    assert.ok(tour);
    assert.equal(tree.getTreeItem(tour).description, "0/2 reviewed here");
    await assert.rejects(session.setReviewed(node, true, "ui-to-db"), /changes are missing/);

    await state.update(`flowCompare.viewed:${session.flow!.file}`, [`${node.id}|${node.repo}|${node.file}|${hunk}`]);
    assert.equal(session.reviewState(node, "ui-to-db"), "Not reviewed", "legacy records must not complete an invalid selection");
    assert.deepEqual(session.reviewedIn(node), [], "invalid selections must not inherit legacy review origins");
    node.hunks = [hunk];
    assert.equal(session.reviewState(node, "ui-to-db"), "Reviewed here", "valid selections retain their review");
    console.log("Invalid review selection tests passed.");
  } finally {
    session.dispose();
  }
}

async function testPrototypeTourId(file: string): Promise<void> {
  const session = new FlowSession(new MemoryState());
  try {
    await session.load(file);
    const node = session.node("logic");
    assert.ok(node && session.flow);
    session.flow.doc.tours.push({ id: "__proto__", title: "Prototype tour", steps: [node.id] });
    await session.setReviewed(node, true, "__proto__");
    const state = graphState(session);
    assert.ok(state);
    const serialized = structuredClone(state);
    const graphNode = serialized.nodes.find((n) => n.id === node.id);
    assert.ok(graphNode);
    assert.equal(graphNode.reviewStates.__proto__, "Reviewed here", "schema-valid tour IDs survive graph serialization");
    assert.equal(graphNode.reviewStates["ui-to-db"], "Reviewed elsewhere");
    assert.deepEqual(graphNode.reviewedIn, ["Prototype tour"]);
    console.log("Prototype tour ID tests passed.");
  } finally {
    session.dispose();
  }
}

async function testNodeClassifications(file: string): Promise<void> {
  const session = new FlowSession(new MemoryState());
  try {
    await session.load(file);
    const node = session.node("logic");
    assert.ok(node && session.flow);
    const tours = session.flow.doc.tours;
    await session.setReviewed(node, true, "ui-to-db");
    const tree = new FlowTree(session);
    const step = tree.step("ui-to-db", 1);
    assert.ok(step);

    for (const [classification, label, name] of [["core", "Core", "★ Logic.Bereken"], ["supporting", "Support", "Logic.Bereken"], ["context", "Context", "Logic.Bereken"]] as const) {
      node.classification = classification;
      const item = tree.getTreeItem(step);
      assert.equal(item.label, `2. ${name}`, "only Core nodes get the star");
      assert.equal(item.description, "Reviewed here | app:.");
      assert.match(item.accessibilityInformation!.label, new RegExp(label));
      assert.ok(item.iconPath instanceof vscode.ThemeIcon);
      assert.equal(item.iconPath.id, "check", "the icon keeps showing review state");
      assert.equal(item.iconPath.color, undefined);
      assert.match(nodeHover(session, node).value, new RegExp(`Classification:.*${label}`));
      const state = graphState(session)!;
      const graphNode: GraphState["nodes"][number] | undefined = state.nodes.find((n) => n.id === node.id);
      assert.ok(graphNode);
      assert.equal(graphNode.classification, classification);
      assert.equal(graphNode.reviewStates["ui-to-db"], "Reviewed here");
      assert.equal(graphNode.reviewStates["logic-context"], "Reviewed elsewhere");
      assert.deepEqual(state.tours[0].steps, ["ctrl", "logic"], "classification does not reorder the tour");
      session.flow.doc.tours = [];
      const looseGroup = tree.getChildren().find((i) => i.kind === "group" && i.id === "loose");
      assert.ok(looseGroup);
      const loose: Item | undefined = tree.getChildren(looseGroup).find((i) => i.kind === "node" && i.node.id === node.id);
      assert.ok(loose);
      const looseItem = tree.getTreeItem(loose);
      assert.equal(looseItem.label, name);
      assert.ok(looseItem.iconPath instanceof vscode.ThemeIcon);
      assert.equal(looseItem.iconPath.id, "history");
      assert.match(String(looseItem.description), /^Reviewed elsewhere/);
      session.flow.doc.tours = tours;
    }

    delete node.classification;
    assert.equal(tree.getTreeItem(step).label, "2. Logic.Bereken", "unclassified nodes keep their original label");
    const unclassifiedItem = tree.getTreeItem(step);
    assert.ok(unclassifiedItem.iconPath instanceof vscode.ThemeIcon);
    assert.equal(unclassifiedItem.iconPath.id, "check");
    assert.equal(graphState(session)!.nodes.find((n) => n.id === node.id)!.classification, undefined);
    assert.doesNotMatch(nodeHover(session, node).value, /Classification:/);
    assert.equal(session.reviewState(node, "ui-to-db"), "Reviewed here", "metadata changes preserve review state");
    console.log("Node classification tests passed (core, supporting, context, unclassified; tour and loose nodes).");
  } finally {
    session.dispose();
  }
}

async function testNodeSelection(file: string): Promise<void> {
  const session = new FlowSession(new MemoryState());
  try {
    await session.load(file);
    const tree = new FlowTree(session);
    const first = tree.step("ui-to-db", 0);
    const second = tree.step("ui-to-db", 1);
    assert.ok(first && second);
    let refreshes = 0;
    tree.onDidChangeTreeData(() => refreshes++);
    assert.equal(tree.activateNode(first), false, "single click only selects");
    assert.equal(tree.activateNode(first), true, "second click opens the same step");
    assert.equal(tree.activateNode(first), false, "a completed double-click resets activation");
    assert.equal(tree.activateNode(second), false, "clicking a different row does not open it");
    assert.deepEqual(session.position, { tourId: "ui-to-db", index: 1 });
    assert.equal(graphState(session)?.selectedNode, "logic");
    assert.equal(refreshes, 0, "selection must not rebuild the tree between clicks");
    await new Promise((resolve) => setTimeout(resolve, 550));
    assert.equal(tree.activateNode(second), false, "a later click on the same row does not open it");

    const loose: Item = { kind: "node", node: session.node("ctrl")! };
    assert.equal(tree.activateNode(loose), false);
    assert.equal(session.position, undefined);
    assert.equal(session.currentNode()?.id, "ctrl");
    assert.equal(graphState(session)?.selectedNode, "ctrl", "loose selection reaches the graph");
    console.log("Node selection tests passed.");
  } finally {
    session.dispose();
  }
}

async function testLocalChanges(file: string, git: (...args: string[]) => string, head: string): Promise<void> {
  const dir = join(file, "..");
  const session = new FlowSession(new MemoryState());
  const changed = (id: string) => graphState(session)!.nodes.find((n) => n.id === id)!.localChanges;
  try {
    await session.load(file);
    assert.equal(changed("logic"), false, "a clean clone at the head commit has no local changes");
    const tree = new FlowTree(session);

    writeFileSync(join(dir, "Logic.cs"), `${readFileSync(join(dir, "Logic.cs"), "utf8")}edited during review\n`);
    await session.refreshLocalChanges();
    assert.equal(changed("logic"), true, "an unstaged edit is a local change");
    assert.equal(changed("ctrl"), false, "only the edited node changes");
    const item = tree.getTreeItem(tree.step("ui-to-db", 1)!);
    assert.match(String(item.description), /^Not reviewed \| Changed locally \| app:\.$/);
    assert.ok(item.tooltip instanceof vscode.MarkdownString);
    assert.match(item.tooltip.value.replaceAll("&nbsp;", " "), /Changed locally: the file in the local clone differs from the flow's head commit/);

    git("checkout", "--", "Logic.cs");
    await session.refreshLocalChanges();
    assert.equal(changed("logic"), false, "reverting the edit clears the indicator");

    writeFileSync(join(dir, "Controller.cs"), "calls Logic\nand more\n");
    git("commit", "-q", "-am", "after the reviewed head");
    await session.refreshLocalChanges();
    assert.equal(changed("ctrl"), true, "a commit after the flow's head commit is a local change");
    git("reset", "-q", "--hard", head);
    await session.refreshLocalChanges();
    assert.equal(changed("ctrl"), false);

    // The repo watcher refreshes the indicator on its own after a save.
    writeFileSync(join(dir, "Logic.cs"), `${readFileSync(join(dir, "Logic.cs"), "utf8")}saved later\n`);
    await waitFor(() => changed("logic") || undefined, "the file watcher reports the saved edit");
    git("checkout", "--", "Logic.cs");
    await waitFor(() => !changed("logic") || undefined, "the file watcher reports the reverted edit");
    session.dispose();

    // A clone path in a subfolder: node files elsewhere in the repository are still compared and watched.
    mkdirSync(join(dir, "sub"), { recursive: true });
    const subFile = join(dir, "sub.flow.yaml");
    writeFileSync(subFile, readFileSync(file, "utf8").replace("path: .", "path: sub"));
    git("config", "diff.relative", "true");
    const sub = new FlowSession(new MemoryState());
    try {
      await sub.load(subFile);
      const subChanged = () => graphState(sub)!.nodes.find((n) => n.id === "logic")!.localChanges;
      assert.equal(subChanged(), false);
      writeFileSync(join(dir, "Logic.cs"), `${readFileSync(join(dir, "Logic.cs"), "utf8")}outside the clone path\n`);
      await waitFor(() => subChanged() || undefined, "the top-level watcher reports an edit outside the clone path");
    } finally {
      git("config", "--unset", "diff.relative");
      git("checkout", "--", "Logic.cs");
      sub.dispose();
    }
    console.log("Local change tests passed.");
  } finally {
    git("reset", "-q", "--hard", head);
    session.dispose();
  }
}

async function testIgnoredEntries(file: string): Promise<void> {
  const session = new FlowSession(new MemoryState());
  const recorded: { uri?: vscode.Uri; selected: vscode.DecorationOptions[]; ignored: vscode.DecorationOptions[] } = { selected: [], ignored: [] };
  class RecordingDecorations extends HunkDecorations {
    override set(uri: vscode.Uri, selected: vscode.DecorationOptions[], ignored: vscode.DecorationOptions[] = []): void {
      Object.assign(recorded, { uri, selected, ignored });
      super.set(uri, selected, ignored);
    }
  }
  const decorations = new RecordingDecorations();
  try {
    await session.load(file);
    const flow = session.flow!;
    const logic = session.node("logic");
    const controller = session.node("ctrl");
    assert.ok(logic && controller);
    const change = session.change(logic.repo, logic.file, undefined);
    assert.ok(change && change.hunks.length === 2);
    logic.hunks = [change.hunks[0].id];
    flow.doc.nodes = [logic];
    flow.doc.ignored = [
      { repo: logic.repo, file: logic.file, hunks: [change.hunks[1].id], reason: "Generated logging changes" },
      { repo: controller.repo, file: controller.file, reason: "Unrelated controller" },
      { repo: "other", file: logic.file, reason: "Same path in another repository" },
    ];
    const tree = new FlowTree(session);
    const group = tree.getChildren().find((item) => item.kind === "group" && item.id === "ignored");
    assert.ok(group);
    assert.equal(tree.getTreeItem(group).label, "Ignored (2)");
    const entries = tree.getChildren(group);
    assert.deepEqual(entries.map((item) => item.kind === "ignored" ? item.index : undefined), [1, 2]);
    assert.deepEqual(tree.getTreeItem(entries[0]).command?.arguments, [1], "filtered entries retain their original command index");
    assert.equal(tree.getTreeItem(entries[0]).label, "Controller.cs");
    assert.equal(flow.doc.ignored.length, 3, "filtering does not remove ignore reasons from the document");

    await openNode(session, decorations, logic);
    assert.ok(recorded.uri);
    assert.match((await vscode.workspace.openTextDocument(recorded.uri)).getText(), /changed 35/, "the hidden ignored hunk remains visible in the whole-file diff");
    assert.equal(recorded.selected.length, 1, "only the node's hunk gets its selected marker");
    assert.equal(recorded.ignored.length, 1, "hidden ignored hunks still have a hover marker");
    assert.equal(recorded.ignored[0].range.start.line, change.hunks[1].newStart - 1);
    const hover = recorded.ignored[0].hoverMessage;
    assert.ok(hover instanceof vscode.MarkdownString);
    assert.match(hover.value.replace(/&nbsp;/g, " "), /Ignored:\*\* Generated logging changes/);
    assert.doesNotMatch(hover.value, /another repository/);

    flow.doc.nodes.push(controller, { ...logic, id: "other-logic", repo: "other" });
    const fullyRepresented = new FlowTree(session);
    assert.ok(!fullyRepresented.getChildren().some((item) => item.kind === "group" && item.id === "ignored"), "empty ignored groups are hidden, including files represented by loose nodes");
    flow.doc.ignored[0].hunks = undefined;
    await openNode(session, decorations, logic);
    assert.equal(recorded.ignored.length, 2, "whole-file ignores annotate all hunks");

    const status = change.file.status;
    change.file.status = "deleted";
    await openNode(session, decorations, logic);
    assert.ok(recorded.uri);
    assert.equal(new URLSearchParams(recorded.uri.query).get("sha"), flow.doc.repos[0].baseSha);
    assert.equal((await vscode.workspace.openTextDocument(recorded.uri)).lineAt(34).text, "line 35");
    assert.equal(recorded.ignored[1].range.start.line, change.hunks[1].oldStart - 1, "deleted-file hover ranges use the base side");
    change.file.status = status;
    console.log("Ignored entry filtering and hunk hover tests passed.");
  } finally {
    decorations.dispose();
    session.dispose();
  }
}

/** Runs inside the VS Code extension host. */
export async function run(): Promise<void> {
  const dir = process.env.FLOW_COMPARE_E2E_REPO;
  if (!dir) throw new Error("The test runner must provide an isolated repository.");
  const extension = vscode.extensions.getExtension("option-a.flow-compare-vscode");
  assert.ok(extension);
  const contribution = extension.packageJSON.contributes.chatSkills[0];
  const bundledSkill = join(extension.extensionUri.fsPath, contribution.path);
  const sourceSkill = join(extension.extensionUri.fsPath, "..", "..", "skills", "flow-compare", "SKILL.md");
  assert.equal(readFileSync(bundledSkill, "utf8"), readFileSync(sourceSkill, "utf8"), "the registered skill contains the complete canonical instructions");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("config", "core.autocrlf", "false");
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
  writeFileSync(join(dir, "Logic.cs"), lines.join("\n") + "\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const base = git("rev-parse", "HEAD");
  git("checkout", "-q", "-b", "feature");
  writeFileSync(join(dir, "Logic.cs"), lines.map((l, i) => (i === 14 ? "changed 15" : i === 34 ? "changed 35" : l)).join("\n") + "\n");
  writeFileSync(join(dir, "Controller.cs"), "calls Logic\n");
  git("add", "-A");
  git("commit", "-q", "-m", "feature");
  const head = git("rev-parse", "HEAD");
  const flowFile = vscode.Uri.file(join(dir, "review.flow.yaml")).fsPath;
  writeFileSync(
    flowFile,
    `version: 1
title: E2E
status: curated
repos:
  - { id: app, path: ., base: main, head: feature, baseSha: ${base}, headSha: ${head} }
nodes:
  - { id: ctrl, repo: app, file: Controller.cs, remark: New controller }
  - { id: logic, repo: app, file: Logic.cs, label: Logic.Bereken, remark: Changes line 15 }
edges:
  - { from: ctrl, to: logic, kind: calls, remark: Passes the request }
tours:
  - { id: ui-to-db, title: UI to DB, steps: [ctrl, logic] }
  - { id: logic-context, title: Logic context, steps: [logic] }
`,
  );
  const otherFlowFile = join(dir, "other.flow.yaml");
  writeFileSync(otherFlowFile, readFileSync(flowFile, "utf8"));
  await testReviewStates(flowFile, otherFlowFile);
  await testInvalidReviewSelection(flowFile);
  await testPrototypeTourId(flowFile);
  await testNodeClassifications(flowFile);
  await testNodeSelection(flowFile);
  await testLocalChanges(flowFile, git, head);

  const placement = vscode.workspace.getConfiguration("flowCompare");
  await placement.update("diffPlacement", "split", vscode.ConfigurationTarget.Global);
  await vscode.commands.executeCommand("flowCompare.openFlow", vscode.Uri.file(flowFile));
  const graphGroup = await waitFor(() => vscode.window.tabGroups.all.find((group) => group.tabs.some((tab) => tab.input instanceof vscode.TabInputWebview)), "graph is open");
  const selectionSession = new FlowSession(new MemoryState());
  await selectionSession.load(flowFile);
  const selectionTree = new FlowTree(selectionSession);
  const selectedStep = selectionTree.step("ui-to-db", 1)!;
  await vscode.commands.executeCommand("flowCompare.selectNode", selectedStep);
  assert.ok(!vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.input instanceof vscode.TabInputTextDiff)), "single tree click does not open a diff");
  await vscode.commands.executeCommand("flowCompare.selectNode", selectedStep);
  selectionSession.dispose();
  const diffGroup = await waitFor(() => vscode.window.tabGroups.all.find((group) => group.tabs.some((tab) => tab.input instanceof vscode.TabInputTextDiff)), "double-click opens a diff");
  assert.notEqual(diffGroup.viewColumn, graphGroup.viewColumn, "diff opens beside the graph");
  await vscode.commands.executeCommand("flowCompare.showGraph");
  assert.ok(graphGroup.tabs.some((tab) => tab.input instanceof vscode.TabInputWebview), "showing the graph does not move it to the diff group");
  await vscode.commands.executeCommand("flowCompare.openStep", "ui-to-db", 0);
  await vscode.commands.executeCommand("flowCompare.next");

  const tab = vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.input instanceof vscode.TabInputTextDiff);
  assert.ok(tab, "a diff tab is open");
  assert.equal(tab.isPreview, true, "flow diffs use a reusable preview");
  assert.equal(vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) => tab.input instanceof vscode.TabInputTextDiff).length, 1, "tour navigation replaces the old diff");
  const input = tab.input as vscode.TabInputTextDiff;
  assert.equal(input.modified.scheme, "flow-compare");
  assert.equal(input.modified.path, "/Logic.cs");
  assert.match(tab.label, /^Logic\.Bereken \(Logic\.cs\)/);

  const original = await vscode.workspace.openTextDocument(input.original);
  const modified = await vscode.workspace.openTextDocument(input.modified);
  assert.equal(original.lineAt(14).text, "line 15");
  assert.equal(modified.lineAt(14).text, "changed 15");

  const editor = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === input.modified.toString());
  assert.ok(editor, "modified side is visible");
  assert.equal(editor.selection.active.line, 11, "cursor at the start of the node's hunk (3 lines of context)");

  await assert.rejects(
    Promise.resolve(vscode.workspace.openTextDocument(vscode.Uri.from({ scheme: "flow-compare", path: "/x", query: `repo=${encodeURIComponent(tmpdir())}&sha=${head}` }))),
    /not part of the loaded flow/,
  );

  await vscode.commands.executeCommand("flowCompare.toggleViewed");
  await vscode.commands.executeCommand("flowCompare.clearReviewed");
  await vscode.commands.executeCommand("flowCompare.markReviewed");
  await vscode.commands.executeCommand("flowCompare.previous");
  const added = vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.label.startsWith("ctrl (Controller.cs)"));
  assert.ok(added, "previous step opens the added file");
  assert.equal((await vscode.workspace.openTextDocument((added.input as vscode.TabInputTextDiff).original)).getText(), "");
  await vscode.commands.executeCommand("workbench.action.focusFirstEditorGroup");
  await waitFor(() => vscode.window.tabGroups.activeTabGroup.viewColumn === graphGroup.viewColumn ? true : undefined, "graph group receives focus");
  await vscode.commands.executeCommand("flowCompare.openStep", "ui-to-db", 1);
  assert.ok(graphGroup.tabs.some((tab) => tab.input instanceof vscode.TabInputWebview), "opening from the graph keeps it visible");
  assert.equal(vscode.window.tabGroups.activeTabGroup.viewColumn, diffGroup.viewColumn, "opening from the graph reuses the existing diff split");
  assert.equal(vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) => tab.input instanceof vscode.TabInputTextDiff).length, 1, "opening from the graph replaces the previous diff");

  await placement.update("diffPlacement", "overGraph", vscode.ConfigurationTarget.Global);
  await vscode.commands.executeCommand("workbench.action.focusFirstEditorGroup");
  await waitFor(() => vscode.window.tabGroups.activeTabGroup.viewColumn === graphGroup.viewColumn ? true : undefined, "graph group receives focus again");
  await vscode.commands.executeCommand("flowCompare.openStep", "ui-to-db", 0);
  const graphTabGroup = vscode.window.tabGroups.all.find((group) => group.viewColumn === graphGroup.viewColumn);
  assert.ok(graphTabGroup?.tabs.some((tab) => tab.input instanceof vscode.TabInputTextDiff), "overGraph opens the diff in the graph's group");
  await placement.update("diffPlacement", undefined, vscode.ConfigurationTarget.Global);

  const commandSession = new FlowSession(new MemoryState());
  try {
    await commandSession.load(flowFile);
    const commandTree = new FlowTree(commandSession);
    await vscode.commands.executeCommand("flowCompare.openWorkingFile", commandTree.step("ui-to-db", 1));
    const working = await waitFor(() => vscode.window.activeTextEditor?.document.uri.scheme === "file" ? vscode.window.activeTextEditor : undefined, "Open File opens the working file");
    assert.equal(working.document.uri.fsPath, vscode.Uri.file(join(dir, "Logic.cs")).fsPath);
    assert.equal(working.document.lineAt(14).text, "changed 15");
    await vscode.commands.executeCommand("flowCompare.openDiff", commandTree.step("ui-to-db", 0));
    await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.label.startsWith("ctrl (Controller.cs)") || undefined, "Open Diff opens the step's diff");
    await assert.rejects(openWorkingFile(commandSession, { id: "gone", repo: "app", file: "Missing.cs", remark: "" }), /does not exist in the local clone/);
  } finally {
    commandSession.dispose();
  }

  // The PATH shim runs the bundled CLI with VS Code's runtime.
  const bin = join(process.env.FLOW_COMPARE_E2E_USER_DATA!, "User", "globalStorage", "option-a.flow-compare-vscode", "bin");
  const output =
    process.platform === "win32"
      ? execFileSync("cmd.exe", ["/d", "/c", join(bin, "flow-compare.cmd"), "validate", flowFile], { encoding: "utf8" })
      : execFileSync(join(bin, "flow-compare"), ["validate", flowFile], { encoding: "utf8" });
  assert.match(output, /^valid: 2 files, 3 hunks, 2 nodes, 1 edges, 2 tours$/m);
  for (const flag of ["-h", "--help"]) {
    const help =
      process.platform === "win32"
        ? execFileSync("cmd.exe", ["/d", "/c", join(bin, "flow-compare.cmd"), flag], { encoding: "utf8" })
        : execFileSync(join(bin, "flow-compare"), [flag], { encoding: "utf8" });
    assert.match(help, /^Usage:\s*\n\s+flow-compare collect/m);
  }
  await testIgnoredEntries(flowFile);
}
