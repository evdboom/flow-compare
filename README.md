# Flow Compare

Flow Compare is a VS Code extension for reviewing committed branch changes in the order the code flows, rather than alphabetically by filename. It shows a graph, guided review tours and Git diffs at the commits recorded in a `*.flow.yaml` document.

A flow document describes three things:

- **Nodes:** reviewable responsibilities, each covering a changed file or selected hunks in that file.
- **Edges:** relationships between nodes, with remarks explaining the calls, data or contracts that connect them.
- **Tours:** ordered paths through the nodes, such as a request moving from UI to API to database.

The extension includes a CLI for collecting and validating flow documents and an MCP server for agents. The [flow-compare skill](skills/flow-compare/SKILL.md) teaches an agent to turn a file-based draft into a coherent review tour.

## Install the extension

You need VS Code 1.101 or later and Git. The installed extension uses VS Code's runtime for its CLI and MCP server; a separate Node.js installation is not required.

1. Download the `.vsix` from the [latest extension download](https://github.com/evdboom/flow-compare/releases/latest).
2. In VS Code, run **Extensions: Install from VSIX...** from the Command Palette and select that file. Alternatively:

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

Building from source requires Node.js 20 or later, npm and Git. From a clone of this repository:

```powershell
npm ci
npm run build
npm run package -w flow-compare-vscode
$version = (Get-Content .\packages\vscode\package.json | ConvertFrom-Json).version
code --install-extension ".\packages\vscode\flow-compare-vscode-$version.vsix"
```

## Install the agent skill

The skill is installed separately; it is not included in the VSIX. Copy the whole [skills/flow-compare](skills/flow-compare) directory, keeping `SKILL.md` inside it.

If you do not have the source repository yet:

```powershell
git clone https://github.com/evdboom/flow-compare.git
Set-Location .\flow-compare
```

For **personal use across repositories**, run this from the source repository root:

```powershell
New-Item -ItemType Directory -Force "$HOME\.copilot\skills" | Out-Null
Copy-Item -Path .\skills\flow-compare -Destination "$HOME\.copilot\skills" -Recurse
```

The resulting file is `~/.copilot/skills/flow-compare/SKILL.md`. This location is supported by Copilot in VS Code and Copilot CLI.

For **one repository only**, copy the directory into the repository you want to review as `.github/skills/flow-compare`, so the file is `.github/skills/flow-compare/SKILL.md`. Choose one location to avoid duplicate skills, and review an existing copy before replacing it.

Start a new agent session. In Copilot Chat, type `/flow-compare` to select the skill, or ask the agent to use the flow-compare skill when preparing a review.

## Prepare a review

1. Open the repository to review in VS Code and check out the branch under review. Collection uses committed changes, not uncommitted working-tree edits.
2. In a new integrated terminal, collect a draft against the target branch:

   ```powershell
   flow-compare collect --base main
   ```

   Replace `main` with your target branch. By default, the current branch is the head and the output is `.flow-compare/<branch>.flow.yaml` at the repository root. Branch names are sanitized for filenames. The folder contains a `.gitignore` so the review document stays out of the branch's diff.

3. Ask your agent to curate the draft, supplying the purpose of the change and any relevant issue or design context:

   > Use the flow-compare skill to curate .flow-compare/feature-name.flow.yaml for review.

   A draft has one node per file and `status: draft`. Curation groups changes by responsibility, explains their connections, orders the tours and validates the result before marking it `curated`.

4. Validate the document:

   ```powershell
   flow-compare validate .flow-compare\feature-name.flow.yaml
   ```

   Have the agent resolve validation errors. A draft warning means the document has not been curated yet. A stale warning means the branch has moved; refresh the recorded commits and hunks before continuing the review.

Collection does not overwrite an existing document unless `--force` is supplied. Keep an already curated document and ask the agent to reconcile new changes rather than replacing its review structure.

## Review in VS Code

1. Run **Flow Compare: Open Flow Document**, or right-click a `*.flow.yaml` file and choose that command.
2. In the **Flow** view, expand a tour and click a step to open its diff. The editor shows the whole file, highlights the node's selected hunks in the gutter and shows its remarks and relationships on hover.
3. Use **Previous Step** and **Next Step** in the view title to walk the current tour.
4. Use the graph to explore relationships. Select a tour to number its steps and dim the other nodes. Click a node to open its diff; hover an edge to read its remark.
5. Mark a step reviewed using its inline action or right-click menu. The view-title check action toggles review for the current step.

Diffs use the pinned commits, not the current working-tree contents. Use VS Code's diff editor controls to switch between side-by-side and inline display.

The view also lists nodes outside tours and validation problems. **Ignored** lists only entries whose files are not already represented by a node, because opening a node shows the whole-file diff. Its count includes only those visible entries, and the group disappears when there are none. Ignored hunks in a node's file retain a muted, dotted gutter marker and their ignore reason on hover; the flow YAML is unchanged. When the flow document changes on disk, the extension reloads it automatically.

### Review states

| Status icon | Label | Meaning |
|---|---|---|
| Open circle | Not reviewed | These changes have no recorded review in this document. |
| Checkmark | Reviewed here | These changes were reviewed in this tour. |
| History | Reviewed elsewhere | Matching changes were reviewed in another tour or outside tours, but not here. |

Hover a step to see **Reviewed in:** and the names of the relevant tours. Use **Mark Reviewed Here** to record this tour's review, or **Clear Review Here** to remove only that review. A tour's progress count includes only steps reviewed here; shared nodes do not automatically complete other tours.

Review state is stored in the VS Code workspace, separately for each flow document and tour. It does not modify the flow YAML or source files. Nodes with identical changed content can share the "elsewhere" indication, but different hunk selections in the same file remain separate. Changed hunks invalidate the matching review state.

Existing checkmarks without tour attribution appear as **Reviewed elsewhere**, with **Earlier review (tour not recorded)** in the tooltip. Nodes outside tours can be marked reviewed using their own inline action.

The graph reflects review state for its selected tour: a checkmark and solid review border mean reviewed here; a history arrow and dashed border mean reviewed elsewhere. The node details show the status and review origins.

## CLI reference

```text
flow-compare collect [repoPath] --base <ref> [--head <ref>] [--out <file>] [--force]
flow-compare collect [repoPath] --base <ref> [--head <ref>] --json
flow-compare validate <flow.yaml> [--json]
flow-compare mcp
```

- `repoPath` defaults to the current directory. `--head` selects a branch or commit instead of the checked-out head.
- `--out` chooses an output location; outside the default folder, collection does not create a `.gitignore`.
- `collect --json` prints changed files and hunk IDs without writing a document.
- `validate` exits with code 1 when the document has errors.
- `mcp` runs the MCP server on standard input/output. Its tools are `get_flow_format`, `create_draft_flow`, `collect_changes` and `validate_flow`.

For the YAML structure and multi-repository documents, see [Flow document format](docs/FORMAT.md).
