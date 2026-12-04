import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { loadFlow } from "@flow-compare/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";

const client = new Client({ name: "flow-compare-tests", version: "1.0.0" });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [resolve(__dirname, "../dist/cli.js"), "mcp"],
});

beforeAll(() => client.connect(transport));
afterAll(() => client.close());

function texts(result: unknown): string[] {
  const parsed = CallToolResultSchema.parse(result);
  expect(parsed.isError).not.toBe(true);
  return parsed.content.map((block) => {
    if (block.type !== "text") throw new Error("Expected a text MCP result.");
    return block.text;
  });
}

function expectFallback(result: unknown): string[] {
  const content = texts(result);
  expect(content[1]).toMatch(/If .*skill.*unavailable.*get_instructions/);
  return content;
}

describe("bundled agent instructions", () => {
  it("returns the complete canonical skill without requiring a repository or installation", async () => {
    const { tools } = await client.listTools();
    expect(tools.find((tool) => tool.name === "get_instructions")).toMatchObject({
      annotations: { readOnlyHint: true },
    });
    const result = await client.callTool({ name: "get_instructions", arguments: {} });
    expect(texts(result)).toEqual([readFileSync(resolve(__dirname, "../../../skills/flow-compare/SKILL.md"), "utf8")]);
  });

  it("keeps existing payloads and supplies conditional fallback guidance, including validation failures", async () => {
    const dir = mkdtempSync(join(tmpdir(), "flow-compare-mcp-"));
    try {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
      git("init", "-q", "-b", "main");
      git("config", "user.email", "t@example.com");
      git("config", "user.name", "t");
      git("config", "core.autocrlf", "false");
      writeFileSync(join(dir, "logic.txt"), "before\n");
      git("add", "-A");
      git("commit", "-q", "-m", "base");
      const baseSha = git("rev-parse", "HEAD");
      git("checkout", "-q", "-b", "feature");
      writeFileSync(join(dir, "logic.txt"), "after\n");
      git("add", "-A");
      git("commit", "-q", "-m", "feature");
      const headSha = git("rev-parse", "HEAD");

      const format = expectFallback(await client.callTool({ name: "get_flow_format", arguments: {} }));
      expect(format[0]).toBe(readFileSync(resolve(__dirname, "../../../docs/FORMAT.md"), "utf8"));
      const changes = expectFallback(await client.callTool({ name: "collect_changes", arguments: { repoPath: dir, base: "main" } }));
      expect(JSON.parse(changes[0])).toMatchObject({ baseSha, headSha, files: [{ path: "logic.txt" }] });
      const draft = expectFallback(await client.callTool({ name: "create_draft_flow", arguments: { repoPath: dir, base: "main" } }));
      const payload = JSON.parse(draft[0]);
      expect(payload).toMatchObject({ file: expect.any(String), nodes: 1, repos: [{ baseSha, headSha }] });
      const valid = expectFallback(await client.callTool({ name: "validate_flow", arguments: { flowPath: payload.file } }));
      expect(JSON.parse(valid[0])).toMatchObject({ valid: true, counts: { files: 1, hunks: 1, nodes: 1 } });

      const loaded = await loadFlow(payload.file);
      loaded.doc.nodes[0].classification = "core";
      writeFileSync(payload.file, stringify(loaded.doc));
      const classified = expectFallback(await client.callTool({ name: "validate_flow", arguments: { flowPath: payload.file } }));
      expect(JSON.parse(classified[0])).toMatchObject({ valid: true, counts: { nodes: 1 } });
      expect((await loadFlow(payload.file)).doc.nodes[0].classification).toBe("core");

      loaded.doc.nodes = [];
      writeFileSync(payload.file, stringify(loaded.doc));
      const invalid = expectFallback(await client.callTool({ name: "validate_flow", arguments: { flowPath: payload.file } }));
      expect(JSON.parse(invalid[0])).toMatchObject({ valid: false, errors: [expect.stringContaining("uncovered")] });
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }, 15_000);
});
