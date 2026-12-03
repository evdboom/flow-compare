import { relative } from "node:path";
import { createDraftFlow } from "@flow-compare/core";
import { collectSummary, validateSummary } from "./commands";
import { runMcpServer } from "./mcp";

const usage = `Usage:
  flow-compare collect [repoPath] --base <ref> [--head <ref>] [--out <file>] [--force]
      Writes a draft flow to <repo>/.flow-compare/<head>.flow.yaml (head defaults to the current branch).
  flow-compare collect [repoPath] --base <ref> [--head <ref>] --json
      Prints the changed files and hunk ids as JSON; writes nothing.
  flow-compare validate <flow.yaml> [--json]
  flow-compare mcp
      Runs the MCP server on stdio.`;

async function main(args: string[]): Promise<number> {
  if (args.length === 1 && (args[0] === "-h" || args[0] === "--help")) {
    process.stdout.write(usage + "\n");
    return 0;
  }
  const [command, ...rest] = args;
  const positional: string[] = [];
  const options = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--json" || rest[i] === "--force") flags.add(rest[i]);
    else if (["--base", "--head", "--out"].includes(rest[i]) && i + 1 < rest.length) options.set(rest[i], rest[++i]);
    else if (rest[i].startsWith("--")) return fail(`Unknown or incomplete option '${rest[i]}'`);
    else positional.push(rest[i]);
  }
  const option = (name: string) => options.get(name);
  const asJson = flags.has("--json");

  switch (command) {
    case "collect": {
      const base = option("--base");
      if (positional.length > 1 || !base) break;
      const repoPath = positional[0] ?? ".";
      if (asJson) {
        if (options.has("--out") || flags.has("--force")) return fail("--json prints the changes; it cannot be combined with --out or --force");
        process.stdout.write(JSON.stringify(await collectSummary(repoPath, base, option("--head")), null, 2) + "\n");
        return 0;
      }
      const draft = await createDraftFlow({ repoPath, base, head: option("--head"), out: option("--out"), force: flags.has("--force") });
      const repo = draft.doc.repos[0];
      process.stdout.write(
        `Draft flow written to ${relative(process.cwd(), draft.file) || draft.file}\n` +
          `  ${repo.head} (${repo.headSha.slice(0, 8)}) against ${repo.base} (merge base ${repo.baseSha.slice(0, 8)}): ${draft.doc.nodes.length} changed files\n` +
          `Next: ask your agent to curate it with the bundled flow-compare skill, then run 'flow-compare validate ${draft.file}' and open it in VS Code (Flow Compare: Open Flow).\n` +
          `If the skill is unavailable, ask the agent to call get_instructions on the Flow Compare MCP server; no skill installation is required.\n`,
      );
      return 0;
    }
    case "validate": {
      if (positional.length !== 1) break;
      const result = await validateSummary(positional[0]);
      if (asJson) {
        process.stdout.write(JSON.stringify(result, null, 2) + "\n");
      } else {
        for (const e of result.errors) process.stdout.write(`error   ${e}\n`);
        for (const w of result.warnings) process.stdout.write(`warning ${w}\n`);
        const c = result.counts;
        process.stdout.write(
          `${result.valid ? "valid" : "invalid"}: ${c.files} files, ${c.hunks} hunks, ${c.nodes} nodes, ${c.edges} edges, ${c.tours} tours\n`,
        );
      }
      return result.valid ? 0 : 1;
    }
    case "mcp":
      await runMcpServer();
      return -1;
  }
  process.stderr.write(usage + "\n");
  return 2;
}

function fail(message: string): number {
  process.stderr.write(`${message}\n\n${usage}\n`);
  return 2;
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
