# Flow Compare

Flow Compare reviews committed branch changes in the order the code flows. A `*.flow.yaml` document groups changes into nodes, connects them in a graph and orders them into guided tours. Clicking a step opens the whole-file diff at the recorded commits, with the node's hunks highlighted.

## Get started

1. Open a **new VS Code integrated terminal** and run `flow-compare --help`. The extension adds its bundled CLI to that terminal's `PATH` and uses VS Code's runtime; no separate Node.js installation is needed. Restart terminals that were already open.
2. [Install the flow-compare agent skill](https://github.com/evdboom/flow-compare#install-the-agent-skill). It is copied separately to your personal or repository skills directory. The extension registers the **Flow Compare** MCP server for VS Code agents without a manual `mcp.json` entry.
3. Run `flow-compare collect --base main` in the repository under review, then ask your agent to curate the draft with the skill.
4. Run **Flow Compare: Open Flow Document** and follow a tour. Use the arrows to move between steps and the graph to explore their relationships.

## Track review progress

Each step shows **Not reviewed**, **Reviewed here** or **Reviewed elsewhere**. Use **Mark Reviewed Here** or **Clear Review Here** on the step's inline action or right-click menu. Hover it to see where matching changes were reviewed.

Progress is specific to the tour. Reviewing a shared node in one tour does not complete it in another. State is stored in the workspace without editing your flow document or source files, and changed hunks invalidate the matching review.

The CLI shim is specific to the VS Code profile and does not modify your user or system `PATH`; it is not automatically available in standalone terminals.

See the [installation and usage guide](https://github.com/evdboom/flow-compare#readme) for VSIX/source installation, skill copying, commands and flow document details.
