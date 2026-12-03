import { dirname, join, resolve } from "node:path";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { runTests } from "@vscode/test-electron";

/** Uses the installed VS Code when VSCODE_EXECUTABLE is set, otherwise downloads one. */
async function main(): Promise<void> {
  const root = resolve(__dirname, "..");
  const temp = mkdtempSync(join(tmpdir(), "flow-compare-e2e-"));
  const userDataDir = join(temp, "user-data");
  const repo = join(temp, "repo");
  try {
    mkdirSync(repo);
    await runTests({
      vscodeExecutablePath: process.env.VSCODE_EXECUTABLE,
      extensionDevelopmentPath: root,
      extensionTestsPath: join(root, "dist-test", "e2e.js"),
      extensionTestsEnv: { FLOW_COMPARE_E2E_USER_DATA: userDataDir, FLOW_COMPARE_E2E_REPO: repo },
      launchArgs: ["--disable-extensions", "--skip-welcome", "--new-window", `--user-data-dir=${userDataDir}`, dirname(root)],
    });
  } finally {
    // The extension's watchers release the repository when the host exits.
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
