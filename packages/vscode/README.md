# Flow Compare

Review branch changes in the order the code flows. Flow Compare groups changed
hunks into a graph and tours, and opens diffs at pinned commits.

## CLI and MCP

After installing the extension, open a **new VS Code integrated terminal** and
run `flow-compare --help`. The bundled CLI is added to that terminal's PATH;
it uses VS Code's runtime. Restart existing terminals to pick up the change.
The Flow Compare MCP server is also available to VS Code agents.

The extension does **not** modify your Windows user or system PATH. To use the
shim from standalone PowerShell, run this in a VS Code PowerShell terminal:

```powershell
Get-Command flow-compare | Select-Object -ExpandProperty Source
```

Add the returned file's parent directory to the other terminal's PATH, or to
your Windows user PATH for future terminals. The shim is specific to the
VS Code profile and may move if the extension is uninstalled or profiles change.

See the [full documentation](https://github.com/evdboom/flow-compare#readme)
for installation, flow documents, standalone CLI setup, and usage.

The extension's integration tests require Node.js 22 or later.
