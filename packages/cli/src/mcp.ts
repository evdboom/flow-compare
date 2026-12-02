import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createDraftFlow } from "@flow-compare/core";
import format from "../../../docs/FORMAT.md";
import { collectSummary, validateSummary } from "./commands";

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });

export async function runMcpServer(): Promise<void> {
  const server = new McpServer({ name: "flow-compare", version: "0.1.0" });

  server.registerTool(
    "get_flow_format",
    { description: "Returns the flow document format (*.flow.yaml), its validation rules and guidance for remarks. Read this before writing a flow." },
    async () => ({ content: [{ type: "text", text: format }] }),
  );

  server.registerTool(
    "collect_changes",
    {
      description:
        "Lists changed files and hunks of a local git clone between the merge base of `base` and `head`, like a pull request. " +
        "Returns baseSha/headSha for the repos entry and hunk ids for nodes. Use `git diff <baseSha> <headSha>` to read the code itself.",
      inputSchema: {
        repoPath: z.string().describe("Absolute path to the local clone (any directory inside it)"),
        base: z.string().describe("Target branch or ref, for example master"),
        head: z.string().optional().describe("Branch or ref under review; defaults to the current branch"),
      },
    },
    async ({ repoPath, base, head }) => json(await collectSummary(repoPath, base, head)),
  );

  server.registerTool(
    "create_draft_flow",
    {
      description:
        "Writes a draft *.flow.yaml with one node per changed file (status: draft) to <repo>/.flow-compare/<head>.flow.yaml, a folder that ignores itself in git. " +
        "The draft is complete but follows the diff, not the code flow: curate it (split nodes by hunks, add edges, tours and remarks), set status: curated, then validate_flow.",
      inputSchema: {
        repoPath: z.string().describe("Absolute path to the local clone (any directory inside it)"),
        base: z.string().describe("Target branch or ref, for example master"),
        head: z.string().optional().describe("Branch or ref under review; defaults to the current branch"),
        force: z.boolean().optional().describe("Overwrite an existing flow file; this discards curation done in it"),
      },
    },
    async ({ repoPath, base, head, force }) => {
      const draft = await createDraftFlow({ repoPath, base, head, force });
      return json({ file: draft.file, nodes: draft.doc.nodes.length, repos: draft.doc.repos });
    },
  );

  server.registerTool(
    "validate_flow",
    {
      description:
        "Validates a *.flow.yaml against the diff at its pinned SHAs: schema, references, and that every hunk is covered by a node or ignored entry. " +
        "Fix every error and repeat until valid is true.",
      inputSchema: { flowPath: z.string().describe("Absolute path to the *.flow.yaml file") },
    },
    async ({ flowPath }) => json(await validateSummary(flowPath)),
  );

  await server.connect(new StdioServerTransport());
}
