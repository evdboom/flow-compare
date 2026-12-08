import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import * as vscode from "vscode";

/**
 * Puts the bundled CLI on PATH for VS Code terminals and offers its MCP server to agents.
 * Both run the CLI with VS Code's own runtime (ELECTRON_RUN_AS_NODE), so no Node install is needed.
 */
export function registerCli(context: vscode.ExtensionContext): void {
  const cli = vscode.Uri.joinPath(context.extensionUri, "dist", "cli.js").fsPath;
  const bin = join(context.globalStorageUri.fsPath, "bin");
  mkdirSync(bin, { recursive: true });
  // Rewritten on every activation: execPath changes when VS Code updates.
  if (process.platform === "win32") {
    writeFileSync(
      join(bin, "flow-compare.cmd"),
      `@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" "${cli}" %*\r\n`,
    );
  } else {
    const shim = join(bin, "flow-compare");
    writeFileSync(shim, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${shellQuote(process.execPath)} ${shellQuote(cli)} "$@"\n`);
    chmodSync(shim, 0o755);
  }
  context.environmentVariableCollection.description = "Adds the flow-compare CLI to PATH.";
  // Also re-apply via shell integration: some extensions (e.g. C# Dev Kit) *replace* PATH at
  // process creation, which drops prepends applied at that same stage.
  context.environmentVariableCollection.prepend("PATH", bin + delimiter, { applyAtProcessCreation: true, applyAtShellIntegration: true });

  const version = (context.extension.packageJSON as { version: string }).version;
  context.subscriptions.push(
    vscode.lm.registerMcpServerDefinitionProvider("flowCompare.mcp", {
      provideMcpServerDefinitions: () => [
        new vscode.McpStdioServerDefinition("Flow Compare", process.execPath, [cli, "mcp"], { ELECTRON_RUN_AS_NODE: "1" }, version),
      ],
    }),
  );
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
