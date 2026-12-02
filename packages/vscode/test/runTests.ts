import { dirname, join, resolve } from "node:path";
import { runTests } from "@vscode/test-electron";

/** Uses the installed VS Code when VSCODE_EXECUTABLE is set, otherwise downloads one. */
async function main(): Promise<void> {
  const root = resolve(__dirname, "..");
  const userDataDir = join(root, ".vscode-test", "user-data");
  await runTests({
    vscodeExecutablePath: process.env.VSCODE_EXECUTABLE,
    extensionDevelopmentPath: root,
    extensionTestsPath: join(root, "dist-test", "e2e.js"),
    extensionTestsEnv: { FLOW_COMPARE_E2E_USER_DATA: userDataDir },
    launchArgs: ["--disable-extensions", "--skip-welcome", "--new-window", `--user-data-dir=${userDataDir}`, dirname(root)],
  });
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
