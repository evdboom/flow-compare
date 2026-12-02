import * as assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";

/** Runs inside the VS Code extension host. */
export async function run(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "flow-compare-e2e-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("config", "core.autocrlf", "false");
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  writeFileSync(join(dir, "Logic.cs"), lines.join("\n") + "\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const base = git("rev-parse", "HEAD");
  git("checkout", "-q", "-b", "feature");
  writeFileSync(join(dir, "Logic.cs"), lines.map((l, i) => (i === 14 ? "changed 15" : l)).join("\n") + "\n");
  writeFileSync(join(dir, "Controller.cs"), "calls Logic\n");
  git("add", "-A");
  git("commit", "-q", "-m", "feature");
  const head = git("rev-parse", "HEAD");
  const flowFile = join(dir, "review.flow.yaml");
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
`,
  );

  await vscode.commands.executeCommand("flowCompare.openFlow", vscode.Uri.file(flowFile));
  await vscode.commands.executeCommand("flowCompare.next");

  const tab = vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.input instanceof vscode.TabInputTextDiff);
  assert.ok(tab, "a diff tab is open");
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
  await vscode.commands.executeCommand("flowCompare.previous");
  const added = vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.label.startsWith("ctrl (Controller.cs)"));
  assert.ok(added, "previous step opens the added file");
  assert.equal((await vscode.workspace.openTextDocument((added.input as vscode.TabInputTextDiff).original)).getText(), "");

  // The PATH shim runs the bundled CLI with VS Code's runtime.
  const bin = join(process.env.FLOW_COMPARE_E2E_USER_DATA!, "User", "globalStorage", "option-a.flow-compare-vscode", "bin");
  const output =
    process.platform === "win32"
      ? execFileSync("cmd.exe", ["/d", "/c", join(bin, "flow-compare.cmd"), "validate", flowFile], { encoding: "utf8" })
      : execFileSync(join(bin, "flow-compare"), ["validate", flowFile], { encoding: "utf8" });
  assert.match(output, /^valid: 2 files, 2 hunks, 2 nodes, 1 edges, 1 tours$/m);
  for (const flag of ["-h", "--help"]) {
    const help =
      process.platform === "win32"
        ? execFileSync("cmd.exe", ["/d", "/c", join(bin, "flow-compare.cmd"), flag], { encoding: "utf8" })
        : execFileSync(join(bin, "flow-compare"), [flag], { encoding: "utf8" });
    assert.match(help, /^Usage:\s*\n\s+flow-compare collect/m);
  }
}
