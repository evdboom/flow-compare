# Flow Compare

Flow Compare is a VS Code extension for reviewing committed changes between branches, tags or commits in the order the code flows, rather than alphabetically by filename. It shows a graph, guided review tours and Git diffs at the commits recorded in a `*.flow.yaml` document.

A flow document describes three things:

- **Nodes:** reviewable responsibilities, each covering a changed file or selected hunks in that file.
- **Edges:** relationships between nodes, with remarks explaining the calls, data or contracts that connect them.
- **Tours:** ordered paths through the nodes, such as a request moving from UI to API to database.

Node classifications identify the **Core** of the change, **Support** work
that enables or verifies it, and related **Context**. A star before the name
marks Core nodes in the list and graph, so the main change stands out from the
plumbing around it.

The extension includes a CLI, an MCP server and the bundled [flow-compare skill](skills/flow-compare/SKILL.md). The skill teaches an agent to turn a file-based draft into a coherent review tour; no manual skill copying is required.

## Example

This example follows a typography change through a guided tour. Core nodes identify the formatter logic; Support nodes cover its regression tests.

![A Flow Compare tour opening a Bindery formatter diff in VS Code](docs/images/bindery-tour-diff.png)

![The graph marks Core formatter logic with a star alongside Support regression tests](docs/images/bindery-graph.png)

## Install the extension

You need VS Code 1.101 or later and Git. The installed extension uses VS Code's runtime for its CLI and MCP server; a separate Node.js installation is not required.

1. Install the extension directly from Extensions in VS Code.
2. Download the `.vsix` from the [latest extension download](https://github.com/evdboom/flow-compare/releases/latest) to install manually.
   1. In VS Code, run **Extensions: Install from VSIX...** from the Command Palette and select that file. Alternatively:

   ```powershell
   code --install-extension "<path-to-downloaded.vsix>"
   ```

3. Open a **new integrated terminal** after the extension activates:

   ```powershell
   flow-compare --help
   ```

The extension adds a profile-specific CLI shim to VS Code terminals. Restart terminals that were already open. It does not change your user or system `PATH`, so the command is not automatically available in standalone terminals.

VS Code agents can use the **Flow Compare** MCP server without a manual `mcp.json` entry.

### Build and install from source

Building from source requires Node.js 22 or later, npm and Git:

```powershell
git clone https://github.com/evdboom/flow-compare.git
Set-Location .\flow-compare
npm ci
npm run build
npm run package -w flow-compare-vscode
$version = (Get-Content .\packages\vscode\package.json | ConvertFrom-Json).version
code --install-extension ".\packages\vscode\flow-compare-vscode-$version.vsix"
```

## Agent instructions

The extension packages and registers the **flow-compare** skill. In clients that support extension-contributed skills, it is available without installing files in your personal or workspace skill directories. In Copilot Chat, type `/` and select the Flow Compare skill, or ask the agent to use it when preparing a review.

If your client does not expose the bundled skill, ask the agent to call **`get_instructions`** on the **Flow Compare** MCP server. This read-only tool returns the complete skill, including its metadata and curation workflow, for use in the current conversation. It does not install or modify files. Flow-format, collection, draft and validation tool results also point to this fallback when the skill is unavailable.

Both paths use the same bundled source. Updating the extension updates the skill and MCP instructions together. Start a fresh agent session after installation or an extension update; instructions already loaded into an existing conversation are not replaced.

Existing personal or workspace copies are optional and can produce duplicate or stale entries. Prefer the bundled skill when your agent lists multiple copies. No particular agent-directory convention is required for extension setup.

## Prepare a review

1. Open the repository to review in VS Code and check out the branch under review, or name it with `--head` (see [Compare tags, commits or a merged pull request](#compare-tags-commits-or-a-merged-pull-request)). Collection uses committed changes, not uncommitted working-tree edits.
2. In a new integrated terminal, collect a draft against the target branch:

   ```powershell
   flow-compare collect --base main
   ```
   Or ask an agent to perform the collection with the `create-draft-flow` tool call.

   Replace `main` with your target branch. By default, the current branch is the head and the output is `.flow-compare/<branch>.flow.yaml` at the repository root. Branch names are sanitized for filenames. The folder contains a `.gitignore` so the review document stays out of the branch's diff.

3. Ask your agent to curate the draft using the bundled skill or MCP instructions, supplying the purpose of the change and any relevant issue or design context:

   > Use the flow-compare skill to curate .flow-compare/feature-name.flow.yaml for review.

   A draft has one unclassified node per file and `status: draft`. Curation groups changes by responsibility, classifies each node, explains their connections, orders the tours and validates the result before marking it `curated`.

4. Validate the document:

   ```powershell
   flow-compare validate .flow-compare\feature-name.flow.yaml
   ```

   Have the agent resolve validation errors. A draft warning means the document has not been curated yet. A stale warning means the branch has moved; refresh the recorded commits and hunks before continuing the review.

Collection does not overwrite an existing document unless `--force` is supplied. Keep an already curated document and ask the agent to reconcile new changes rather than replacing its review structure.

### Compare tags, commits or a merged pull request

`--base` and `--head` accept any Git revision: a branch, a tag, a full or abbreviated commit SHA or an expression such as `abc1234^1`. The head does not need to be checked out. Collection compares the head with the merge base of base and head, as a pull request does:

```powershell
flow-compare collect --base v1.2.0 --head v1.3.0
```

When the target branch already contains the head, for example after a pull request has been merged, there are no changes to compare. Collection then stops with an error rather than writing an empty draft. To review a merged pull request, compare the commits that the merge put on the target branch:

| Merge method | Command | Result |
|---|---|---|
| Merge commit | `flow-compare collect --base <merge>^1 --head <merge>` | All commits of the pull request. |
| Squash | `flow-compare collect --base <squash>^1 --head <squash>` | The single squash commit, which contains the whole pull request. |
| Rebase | `flow-compare collect --base <commit before the first rebased commit> --head <last rebased commit>` | All rebased commits. |

`<merge>` and `<squash>` are the commit that the merge created on the target branch. `^1` is its first parent: the target branch just before the merge. A rebase merge creates one commit per pull-request commit, so `<last rebased commit>^1` as base would show only the last one.

The document is named after the head as given, for example `.flow-compare/v1.3.0.flow.yaml`. A full commit SHA is shortened to its first 12 characters.

The stale warning resolves `head` and the merge base again. A commit SHA always resolves to the same commit and a tag changes only when it is re-created. A branch used as base can still change the merge base: when a reviewed head is later merged into that branch, the document becomes stale. A merged pull request reviewed with base `<merge>^1` and head `<merge>` does not become stale.

## Review in VS Code

1. Run **Flow Compare: Open Flow Document**, or right-click a `*.flow.yaml` file and choose that command. Opening `feature-name.flow.yaml` sets the sidebar title to **Flow Compare: feature-name**.
2. In the **Flow** view, expand a tour and click a step to select it and focus it in the graph. Double-click (or press **Enter**) to open its diff. The editor shows the whole file, highlights the node's selected hunks in the gutter and shows its remarks and relationships on hover.
3. Use **Previous Step** and **Next Step** in the view title to walk the current tour.
4. Use the graph to explore relationships. Select a tour to number its steps and dim the other nodes. Click a node or edge to select it and keep its details visible; double-click a node to open its diff. Click elsewhere in the graph, including inside a repository group, to clear the selection. Hovering over a node or edge gives it a separate highlight and previews its details when nothing is selected. Navigating a tour centers the active step and shows its details.
5. Mark a step reviewed using its inline action, its right-click menu in the list, or its right-click menu in the graph. The view-title check action toggles review for the current step.

Diffs use the pinned commits, not the current working-tree contents. To edit while reviewing, use **Open File** on a step or graph node: it opens the file from the local clone in the same editor group where a diff would open. **Open File** does not change the selected step. If the file does not exist in the local clone, an error message suggests opening the diff instead. Use VS Code's diff editor controls to switch between side-by-side and inline display.

A diff opens in the active editor group, unless that group contains the graph. Double-clicking in the graph makes the graph's group active. In that case, `flowCompare.diffPlacement` decides where the diff opens:

| Value | Placement |
|---|---|
| `auto` (default) | Reuse another editor group if one exists. Otherwise, split beside the graph when the graph is at least `flowCompare.splitMinWidth` pixels wide (default `1400`), or cover the graph when it is narrower, such as on a laptop. |
| `split` | Keep the graph visible: reuse another editor group, or split beside the graph. |
| `overGraph` | Open in the graph's group, covering the graph. |

The graph opens in the active editor group and stays in its group when shown again.

Diffs open as preview tabs, so each new diff replaces the previous one instead of adding a tab. This requires VS Code's **Workbench > Editor: Enable Preview** setting, which is on by default. Use **Keep Open** on a diff tab to retain it.

The view also lists nodes outside tours and validation problems. **Ignored** lists only entries whose files are not already represented by a node, because opening a node shows the whole-file diff. Its count includes only those visible entries, and the group disappears when there are none. Ignored hunks in a node's file retain a muted, dotted gutter marker and their ignore reason on hover; the flow YAML is unchanged. When the flow document changes on disk, the extension reloads it automatically.

### Node classifications

In the list and the graph, a star (★) before the node name marks Core nodes.
Support and Context nodes have no marker; their classification appears in the tooltip and the
graph's node details. The list icon always shows review state. The selected
graph node has a focus-colored border, including in **All nodes**.

Node classification is separate from review state. `core` marks the main
behavior, logic or contract being changed; `supporting` marks work required
to enable or verify it; `context` marks related explanatory changes. The
optional `classification` field belongs to each node in the flow document.
Omitting it leaves the node unclassified. Classification does not change
tour order or recorded review progress. See [Node classifications](docs/FORMAT.md#node-classifications).

### Review states

| Status icon | Label | Meaning |
|---|---|---|
| Open circle | Not reviewed | These changes have no recorded review in this document. |
| Checkmark | Reviewed here | These changes were reviewed in this tour. |
| History | Reviewed elsewhere | Matching changes were reviewed in another tour or outside tours, but not here. |

Hover a step to see **Reviewed in:** and the names of the relevant tours. Use **Mark Reviewed Here** to record this tour's review, or **Clear Review Here** to remove only that review. A tour's progress count includes only steps reviewed here; shared nodes do not automatically complete other tours.

Review state is stored in the VS Code workspace, separately for each flow document and tour. It does not modify the flow YAML or source files. Nodes with identical changed content can share the "elsewhere" indication, but different hunk selections in the same file remain separate. Changed hunks invalidate the matching review state.

Existing checkmarks without tour attribution appear as **Reviewed elsewhere**, with **Earlier review (tour not recorded)** in the tooltip. Nodes outside tours can be marked reviewed using their own inline action.

### Node actions

Steps and nodes in the **Flow** view and nodes in the graph offer the same actions:

| Action | Effect |
|---|---|
| **Mark Reviewed** / **Clear Review** | Records or removes the review for the node in its review scope (see below). The list labels these **Mark Reviewed Here** and **Clear Review Here**. |
| **Open Diff** | Opens the pinned diff, as double-clicking does. |
| **Open File** | Opens the current file from the local clone. |

In the list, these actions are on the step's right-click menu; **Open File** and the review action are also inline buttons. In the graph, right-click a node to open its action menu. A selected node also has an **Actions…** button in its details, which opens the same menu from the keyboard. Use the arrow keys to move through the menu and **Escape** to close it. The menu closes when you click elsewhere, move or zoom the graph, or the window loses focus. Right-clicking a node does not change the selection. Groups, edges and the background have no menu.

In the graph, the review action applies to the selected tour if the node is part of it, and outside tours otherwise (including in **All nodes**). A checkmark and solid review border mean reviewed in that scope; a history arrow and dashed border mean reviewed elsewhere. Clearing a review leaves reviews in other scopes intact. Selection overrides the border with the theme's focus color; the review marker remains visible. The node details show the status and review origins.

If the flow switches or reloads while the graph menu is open, the menu closes. A review or **Open File** choice that reaches the extension after such a change is not applied; an error message asks you to open the node's menu again.

### Local changes

A node is **Changed locally** when its file in the local clone differs from the flow's `head` commit. This includes later commits, staged and unstaged edits, deleted files and new untracked files. Files ignored by Git do not count. The list shows **Changed locally** in the step description and tooltip; the graph adds ✎ to the node label and a note to its details.

The indicator compares whole files: an edit anywhere in the file marks every node for that file. It updates when files in the repository change on disk, including Git operations such as commit, checkout and reset, and when the VS Code window regains focus. Unsaved editor changes are not included until they are saved. A repository whose clone is unavailable, or that does not contain the `head` commit, shows no indicator.

## CLI reference

```text
flow-compare collect [repoPath] --base <ref> [--head <ref>] [--out <file>] [--force]
flow-compare collect [repoPath] --base <ref> [--head <ref>] --json
flow-compare validate <flow.yaml> [--json]
flow-compare mcp
```

- `repoPath` defaults to the current directory. `--base` and `--head` accept a branch, tag or commit; `--head` defaults to the checked-out branch, or the commit when HEAD is detached.
- `--out` chooses an output location; outside the default folder, collection does not create a `.gitignore`.
- `collect --json` prints changed files and hunk IDs without writing a document.
- `validate` exits with code 1 when the document has errors.
- `mcp` runs the MCP server on standard input/output. Its tools are `get_instructions`, `get_flow_format`, `create_draft_flow`, `collect_changes` and `validate_flow`. `get_instructions` provides the curation workflow when the agent cannot access the bundled skill.

For the YAML structure and multi-repository documents, see [Flow document format](docs/FORMAT.md).
