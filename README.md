# Flow Compare

Review branch changes in the order the code flows instead of alphabetically.
A `*.flow.yaml` groups changed hunks into nodes, connects them with remarked
edges and orders them into tours. The VS Code extension shows the graph and
opens side-by-side or inline diffs at the pinned commits.

## Workflow

1. **Install** the extension (see [Install](#install)). It brings the
   `flow-compare` CLI and the MCP server along.
2. **Collect** a draft from the repo under review, in a VS Code terminal:

   ```
   flow-compare collect --base master
   ```

   This writes `.flow-compare/<branch>.flow.yaml` in the repo root, for the
   current branch (`--head <ref>` for another one). The `.flow-compare`
   folder contains a `.gitignore` with `*`, so the flow never shows up in
   `git status` or in the branch.
3. **Curate** the draft with an agent. The draft is complete but has one
   node per changed file, no edges and no tours, and `status: draft`. Ask
   the agent, with the [flow-compare skill](skills/flow-compare/SKILL.md),
   to curate it:

   > Curate .flow-compare/feature-x.flow.yaml for review.

   The agent splits nodes by responsibility, adds edges, remarks and tours,
   sets `status: curated` and validates until there are no errors.
4. **Review**: run **Flow Compare: Open Flow Document** (or right-click the
   file) and follow a tour.

`flow-compare validate <file>` reports a `draft` warning until the status is
`curated`.

## Install

Once published, install the extension from the VS Code Marketplace as
`option-a.flow-compare-vscode`, or download the VSIX from
[GitHub Releases](https://github.com/evdboom/flow-compare/releases).
To build and install it locally:

```
npm install
npm run build
npm run package -w flow-compare-vscode
code --install-extension packages/vscode/flow-compare-vscode-0.1.0.vsix
```

What comes along with the extension:

- **CLI in VS Code terminals.** After the extension activates, open a new
  integrated terminal and run `flow-compare --help`. The extension adds a
  `flow-compare` shim to that terminal's `PATH`; it runs with VS Code's own
  runtime. Relaunch existing terminals to pick up the change. The extension
  does not change the system or user `PATH`, so a separate PowerShell window
  will not find the command automatically.
- **MCP server for VS Code agents.** The extension registers the
  *Flow Compare* MCP server; Copilot Chat in agent mode lists its tools
  without an `mcp.json` entry.

To use the installed extension's shim in standalone Windows PowerShell, first
run this in a VS Code PowerShell terminal after the extension has activated:

```powershell
Get-Command flow-compare | Select-Object -ExpandProperty Source
```

In the standalone terminal, add the returned file's parent directory to the
current session's `PATH` (replace the example with the directory you found):

```powershell
$env:PATH = "<shim-directory>;$env:PATH"
flow-compare --help
```

This lasts only for that terminal session. To make it permanent, add the
directory to your Windows user `PATH` and open a new terminal. The shim is
profile-specific and is rewritten when the extension activates; its location
may change if you switch VS Code profiles or uninstall the extension.

Alternatively, for terminals outside VS Code and other agents, install the CLI
globally from a built source checkout (requires Node.js 20 and the build above):

```
npm install -g ./packages/cli
```

Then register the MCP server in the agent's configuration, for example
Copilot CLI (`~/.copilot/mcp-config.json`):

```json
{
  "mcpServers": {
    "flow-compare": { "type": "local", "command": "flow-compare", "args": ["mcp"], "tools": ["*"] }
  }
}
```

Copy `skills/flow-compare` to the agent's skills folder (for example
`~/.copilot/skills/flow-compare`) so the agent knows how to curate.

## CLI

```
flow-compare collect [repoPath] --base <ref> [--head <ref>] [--out <file>] [--force]
flow-compare collect [repoPath] --base <ref> [--head <ref>] --json
flow-compare validate <flow.yaml> [--json]
flow-compare mcp
```

- `collect` writes the draft. `repoPath` is any directory in the repo and
  defaults to the current directory. `head` defaults to the current branch,
  or the commit when HEAD is detached. The file name is the head with `/`
  and other unusual characters replaced by `-`, for example `feature/x`
  becomes `feature-x.flow.yaml`. An existing file is not overwritten
  without `--force`, because that would discard its curation. With `--out`
  the file goes elsewhere and no `.gitignore` is written.
- `collect --json` prints the changed files and hunk ids and writes nothing.
- `validate` exits with 1 when the flow has errors.

MCP tools: `get_flow_format`, `collect_changes`, `create_draft_flow`,
`validate_flow`.

## Using the extension

1. Run **Flow Compare: Open Flow Document** (or right-click a `*.flow.yaml`).
2. The Flow view lists tours, nodes outside tours, ignored files and
   validation problems. Click a step to open its diff; the hunks of that node
   are marked in the gutter and show the remark and edges on hover.
3. The graph opens beside the diff. Pick a tour to number its steps and dim
   the rest; click a node to open its diff, hover an edge to read its remark.
4. Use the arrows in the view title to walk a tour and the check button (or
   the checkbox) to mark a step viewed. Viewed state is stored per workspace
   and resets when the hunks of a node change.
5. Toggle side-by-side and inline with VS Code's own diff editor setting.

The flow file is watched; when an agent rewrites it the view reloads.

## Packages

| Package | Purpose |
|---|---|
| `packages/core` | Flow schema, git diff collection with stable hunk ids, draft flows, validation |
| `packages/cli` | `flow-compare collect`, `validate` and `mcp` (stdio MCP server), bundled into one file |
| `packages/vscode` | Extension: Flow view, graph webview, diffs, CLI shim and MCP server registration |
| `skills/flow-compare/SKILL.md` | Agent skill for curating a flow document |
| `docs/FORMAT.md` | Flow document format and validation rules |

Run the tests with `npm test`. The extension test needs VS Code:
`$env:VSCODE_EXECUTABLE = '<path to Code.exe>'; npm run test:e2e -w flow-compare-vscode`
(without the variable it downloads VS Code).

## Releases

Publish a GitHub Release with a stable `vX.Y.Z` (or `X.Y.Z`) tag. The release
workflow builds a versioned VSIX, attaches it to the release, and publishes it
to the VS Code Marketplace. Configure the repository secret
`VSCODE_EXTENSION_PAT` with a Marketplace publishing PAT for `option-a` first.
The Marketplace step fails if the secret is missing; the VSIX remains attached.

## Design notes

- Diffs are taken between the pinned `baseSha` (merge base) and `headSha`,
  never the working tree, so the review matches what the flow describes.
  When a branch moves, validate warns `stale`; let the agent refresh the
  SHAs and hunk ids.
- A hunk id is a hash of the path and the changed lines. It survives line
  shifts and changes when the content changes.
- Multiple repos: add a `repos` entry per local clone; nodes in different
  repos connect through edges and are grouped per repo in the graph.
  `collect` drafts one repo; the agent merges drafts or adds repos while
  curating.
