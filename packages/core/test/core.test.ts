import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { changedSince, checkFlow, collectChanges, createDraftFlow, loadFlow, validateFlow, type ChangedFile, type FlowDocument, workingTopLevel } from "../src";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "flow-compare-"));
  dirs.push(dir);
  const run = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  run("init", "-q", "-b", "main");
  run("config", "user.email", "t@example.com");
  run("config", "user.name", "t");
  run("config", "core.autocrlf", "false");
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  const commit = (message: string) => {
    run("add", "-A");
    run("commit", "-q", "-m", message);
    return run("rev-parse", "HEAD");
  };
  return { dir, run, write, commit };
}

const lines = (count: number, prefix = "line") => Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}`).join("\n") + "\n";

describe("collectChanges", () => {
  it("reports added, deleted, modified and renamed files against the merge base", async () => {
    const r = repo();
    r.write("keep.txt", lines(30));
    r.write("gone.txt", "bye\n");
    r.write("old name.txt", lines(20, "same"));
    r.commit("base");
    r.run("checkout", "-q", "-b", "feature");
    r.write("keep.txt", lines(30).replace("line 2\n", "changed 2\n").replace("line 25\n", "changed 25\n"));
    r.write("new.txt", "hi\n");
    rmSync(join(r.dir, "gone.txt"));
    r.run("mv", "old name.txt", "new name.txt");
    const head = r.commit("feature");
    r.run("checkout", "-q", "main");
    r.write("main-only.txt", "x\n");
    r.commit("main moves on");

    const changes = await collectChanges(r.dir, "main", "feature");

    expect(changes.headSha).toBe(head);
    const byPath = Object.fromEntries(changes.files.map((f) => [f.path, f]));
    expect(Object.keys(byPath).sort()).toEqual(["gone.txt", "keep.txt", "new name.txt", "new.txt"]);
    expect(byPath["gone.txt"].status).toBe("deleted");
    expect(byPath["new.txt"].status).toBe("added");
    expect(byPath["new name.txt"]).toMatchObject({ status: "renamed", oldPath: "old name.txt", hunks: [] });
    expect(byPath["keep.txt"].hunks).toHaveLength(2);
    expect(byPath["keep.txt"].hunks[1]).toMatchObject({ newStart: 22, added: 1, removed: 1 });
  });

  it("keeps hunk ids when only line numbers shift and changes them when content changes", async () => {
    const r = repo();
    r.write("a.txt", lines(40));
    r.commit("base");
    r.run("checkout", "-q", "-b", "feature");
    r.write("a.txt", lines(40).replace("line 30\n", "changed 30\n"));
    r.commit("one");
    const first = (await collectChanges(r.dir, "main", "feature")).files[0].hunks[0];

    r.write("a.txt", "inserted\n" + lines(40).replace("line 30\n", "changed 30\n"));
    r.commit("shift");
    const shifted = (await collectChanges(r.dir, "main", "feature")).files[0].hunks;
    expect(shifted.map((h) => h.id)).toContain(first.id);
    expect(shifted.find((h) => h.id === first.id)!.newStart).toBe(first.newStart + 1);

    r.write("a.txt", "inserted\n" + lines(40).replace("line 30\n", "changed again 30\n"));
    r.commit("edit");
    const edited = (await collectChanges(r.dir, "main", "feature")).files[0].hunks;
    expect(edited.map((h) => h.id)).not.toContain(first.id);
  });

  it("gives identical hunks in one file distinct ids", async () => {
    const r = repo();
    r.write("a.txt", lines(10, "x") + lines(10, "y"));
    r.commit("base");
    r.run("checkout", "-q", "-b", "feature");
    r.write("a.txt", "dup\n" + lines(10, "x") + "dup\n" + lines(10, "y"));
    r.commit("dups");
    const hunks = (await collectChanges(r.dir, "main", "feature")).files[0].hunks;
    expect(hunks).toHaveLength(2);
    expect(hunks[1].id).toBe(`${hunks[0].id}-2`);
  });

  it("ignores user diff configuration, so hunks match across machines", async () => {
    const r = repo();
    r.write("a.txt", lines(40));
    r.write("doc.bin", "plain\n");
    r.commit("base");
    r.run("checkout", "-q", "-b", "feature");
    r.write("a.txt", lines(40).replace("line 10\n", "changed 10\n").replace("line 20\n", "changed 20\n"));
    r.write("doc.bin", "plain changed\n");
    r.commit("feature");
    const marker = join(r.dir, "textconv-ran");
    r.write(".git/info/attributes", "*.bin diff=conv\n");
    r.run("config", "diff.conv.textconv", `node -e "require('fs').writeFileSync(process.argv[1],'');process.stdout.write('converted')" ${JSON.stringify(marker)}`);
    r.run("config", "diff.interHunkContext", "10");
    r.run("config", "diff.algorithm", "patience");

    const files = (await collectChanges(r.dir, "main", "feature")).files;

    expect(files.find((f) => f.path === "a.txt")!.hunks).toHaveLength(2);
    expect(files.find((f) => f.path === "doc.bin")!.hunks).toHaveLength(1);
    expect(existsSync(marker)).toBe(false);
  });

  it("rejects refs that look like options", async () => {
    const r = repo();
    r.write("a.txt", "a\n");
    r.commit("base");
    await expect(collectChanges(r.dir, "--output=x", "main")).rejects.toThrow("Invalid git ref '--output=x'");
  });

  it("compares tags and commit SHAs", async () => {
    const r = repo();
    r.write("a.txt", "a\n");
    r.commit("v1");
    r.run("tag", "v1");
    r.write("b.txt", "b\n");
    const head = r.commit("v2");
    r.run("tag", "-a", "v2", "-m", "release 2");

    const byTag = await collectChanges(r.dir, "v1", "v2");
    const bySha = await collectChanges(r.dir, r.run("rev-parse", "v1"), head.slice(0, 7));

    expect(byTag.headSha).toBe(head);
    expect(byTag.files.map((f) => f.path)).toEqual(["b.txt"]);
    expect(bySha).toEqual(byTag);
  });

  it("collects a merged pull request from its merge commit and rejects an already merged head", async () => {
    const r = repo();
    r.write("a.txt", "a\n");
    r.commit("base");
    r.run("checkout", "-q", "-b", "feature");
    r.write("one.txt", "1\n");
    r.commit("first");
    r.write("two.txt", "2\n");
    const head = r.commit("second");
    r.run("checkout", "-q", "main");
    r.write("main-only.txt", "x\n");
    r.commit("main moves on");
    r.run("merge", "-q", "--no-ff", "-m", "merge feature", "feature");

    const merged = await collectChanges(r.dir, "main^1", "main");

    expect(merged.files.map((f) => f.path)).toEqual(["one.txt", "two.txt"]);
    await expect(collectChanges(r.dir, "main", head)).rejects.toThrow("No changes to collect between 'main'");
  });

  it("rejects commits with identical trees even when the head is not an ancestor of the base", async () => {
    const r = repo();
    r.write("a.txt", "a\n");
    const base = r.commit("base");
    r.write("a.txt", "temporary\n");
    r.commit("change");
    r.write("a.txt", "a\n");
    const head = r.commit("restore");

    expect(r.run("merge-base", base, head)).toBe(base);
    await expect(collectChanges(r.dir, base, head)).rejects.toThrow(`No changes to collect between '${base}' and '${head}'`);
  });
});

describe("changedSince", () => {
  it("reports node paths changed after the pinned head, staged, unstaged, deleted or untracked", async () => {
    const r = repo();
    for (const path of ["later.txt", "staged.txt", "edited.txt", "deleted.txt", "same.txt", "[ab].txt"]) r.write(`src/${path}`, "pinned\n");
    r.write("root.txt", "pinned\n");
    const head = r.commit("pinned");
    r.write("root.txt", "outside the clone path\n");
    r.write("src/later.txt", "later commit\n");
    r.commit("after review");
    r.write("src/staged.txt", "staged\n");
    r.run("add", "src/staged.txt");
    r.write("src/edited.txt", "unsaved in git\n");
    rmSync(join(r.dir, "src/deleted.txt"));
    r.write("src/untracked.txt", "new\n");
    r.write("src/a.txt", "matches the glob, not the literal path\n");
    // A user's diff.relative setting must not make names relative to the clone path.
    r.run("config", "diff.relative", "true");
    const paths = ["later.txt", "staged.txt", "edited.txt", "deleted.txt", "same.txt", "untracked.txt", "[ab].txt"].map((p) => `src/${p}`).concat("root.txt");

    // Paths stay relative to the top level when the clone path points at a subfolder.
    const changed = await changedSince(join(r.dir, "src"), head, paths);

    expect([...changed].sort()).toEqual(["root.txt", "src/deleted.txt", "src/edited.txt", "src/later.txt", "src/staged.txt", "src/untracked.txt"]);
    expect(r.run("status", "--porcelain", "--", "src/staged.txt")).toBe("M  src/staged.txt");
    await expect(changedSince(r.dir, head, [])).resolves.toEqual(new Set());
    await expect(changedSince(r.dir, "--output=x", paths)).rejects.toThrow("Invalid git ref");
  });

  it("checks large path lists in several git calls", async () => {
    const r = repo();
    r.write("first.txt", "pinned\n");
    r.write("last.txt", "pinned\n");
    const head = r.commit("pinned");
    r.write("first.txt", "edited\n");
    r.write("last.txt", "edited\n");
    // 400 paths of about 100 characters exceed one 16K-character batch.
    const missing = Array.from({ length: 400 }, (_, i) => `${"deep/".repeat(18)}${i}.txt`);

    const changed = await changedSince(r.dir, head, ["first.txt", ...missing, "last.txt"]);

    expect([...changed].sort()).toEqual(["first.txt", "last.txt"]);
  });
});

describe("workingTopLevel", () => {
  it("resolves the top level from a subfolder, keeping the spelling of the given path", async () => {
    const r = repo();
    r.write("src/file.txt", "x\n");
    r.commit("initial");
    // Git reports the target of a link (a junction on Windows) as the top level; the reviewer's spelling is kept.
    const dir = `${r.dir}-link`;
    symlinkSync(r.dir, dir, "junction");
    try {
      await expect(workingTopLevel(join(dir, "src"))).resolves.toBe(resolve(dir));
      await expect(workingTopLevel(dir)).resolves.toBe(resolve(dir));
    } finally {
      rmSync(dir);
    }
  });
});

describe("validateFlow", () => {
  const files: ChangedFile[] = [
    {
      path: "Api/Controller.cs",
      status: "modified",
      binary: false,
      hunks: [
        { id: "h1", header: "@@ -1 +1 @@", oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, added: 1, removed: 1 },
        { id: "h2", header: "@@ -9 +9 @@", oldStart: 9, oldLines: 1, newStart: 9, newLines: 1, added: 1, removed: 1 },
      ],
    },
    { path: "Server/Logic.cs", status: "added", binary: false, hunks: [] },
  ];
  const changes = new Map([["app", files]]);
  const sha = "a".repeat(40);
  const doc = (overrides: Partial<FlowDocument>): FlowDocument => ({
    version: 1,
    title: "t",
    status: "curated",
    repos: [{ id: "app", path: ".", base: "main", head: "feature", baseSha: sha, headSha: sha }],
    nodes: [
      { id: "ctrl", repo: "app", file: "Api/Controller.cs", hunks: ["h1"], remark: "entry" },
      { id: "logic", repo: "app", file: "Server/Logic.cs", remark: "logic" },
    ],
    edges: [{ from: "ctrl", to: "logic", kind: "calls", remark: "calls Bereken" }],
    tours: [{ id: "ui-to-db", title: "UI to DB", steps: ["ctrl", "logic"] }],
    ignored: [{ repo: "app", file: "Api/Controller.cs", hunks: ["h2"], reason: "formatting" }],
    ...overrides,
  });
  const codes = (d: FlowDocument) => validateFlow(d, changes).map((i) => `${i.severity}:${i.code}`);

  it("accepts a complete flow", () => {
    expect(validateFlow(doc({}), changes)).toEqual([]);
  });

  it("reports hunks that no node or ignored entry covers", () => {
    const issues = validateFlow(doc({ ignored: [] }), changes);
    expect(issues).toEqual([
      { severity: "error", code: "uncovered", message: "Change app:Api/Controller.cs @@ -9 +9 @@ is not part of any node or ignored entry" },
    ]);
  });

  it("covers every hunk of a file when a node has no hunk list", () => {
    const d = doc({ nodes: [{ id: "ctrl", repo: "app", file: "Api/Controller.cs", remark: "all" }, doc({}).nodes[1]], ignored: [] });
    expect(codes(d)).toEqual([]);
  });

  it("reports unknown repos, unchanged files and unknown hunks", () => {
    const d = doc({
      nodes: [
        ...doc({}).nodes,
        { id: "x", repo: "other", file: "a.cs", remark: "r" },
        { id: "y", repo: "app", file: "Unchanged.cs", remark: "r" },
        { id: "z", repo: "app", file: "Api/Controller.cs", hunks: ["nope"], remark: "r" },
      ],
      tours: [{ id: "all", title: "all", steps: ["ctrl", "logic", "x", "y", "z"] }],
    });
    expect(codes(d)).toEqual(["error:unknown-repo", "error:file-not-changed", "error:unknown-hunk"]);
  });

  it("reports duplicate ids, dangling and self edges, and unknown tour steps", () => {
    const d = doc({
      nodes: [...doc({}).nodes, { id: "logic", repo: "app", file: "Server/Logic.cs", remark: "again" }],
      edges: [
        { from: "ctrl", to: "missing", kind: "calls", remark: "r" },
        { from: "ctrl", to: "ctrl", kind: "uses", remark: "r" },
      ],
      tours: [{ id: "t", title: "t", steps: ["ctrl", "logic", "ghost"] }],
    });
    expect(codes(d)).toEqual(["error:duplicate-id", "error:unknown-node", "error:self-edge", "error:unknown-node"]);
  });

  it("warns about nodes outside every tour only when tours exist", () => {
    expect(codes(doc({ tours: [{ id: "t", title: "t", steps: ["ctrl"] }] }))).toEqual(["warning:not-in-tour"]);
    expect(codes(doc({ tours: [] }))).toEqual([]);
  });

  it("warns that a draft still needs curation", () => {
    expect(codes(doc({ status: "draft" }))).toEqual(["warning:draft"]);
  });
});

describe("createDraftFlow", () => {
  function featureRepo(branch: string) {
    const r = repo();
    r.write("src/a b.txt", lines(5));
    r.write("src/a-b.txt", lines(5));
    r.commit("base");
    r.run("checkout", "-q", "-b", branch);
    r.write("src/a b.txt", lines(5).replace("line 2\n", "changed\n"));
    r.write("src/a-b.txt", lines(5).replace("line 4\n", "changed\n"));
    r.commit("feature");
    return r;
  }

  it("writes a complete draft for the current branch into a self-ignored .flow-compare folder", async () => {
    const r = featureRepo("feature/x");

    const result = await createDraftFlow({ repoPath: join(r.dir, "src"), base: "main" });

    expect(result.file).toBe(resolve(r.run("rev-parse", "--show-toplevel"), ".flow-compare", "feature-x.flow.yaml"));
    expect(r.run("status", "--porcelain")).toBe("");
    const checked = await checkFlow(result.file);
    expect(checked.issues.map((i) => `${i.severity}:${i.code}`)).toEqual(["warning:draft"]);
    expect(checked.doc.repos[0]).toMatchObject({ path: "..", base: "main", head: "feature/x" });
    expect(checked.doc.nodes.map((n) => n.file)).toEqual(["src/a b.txt", "src/a-b.txt"]);
    expect(checked.doc.nodes.every((n) => n.classification === undefined)).toBe(true);
    expect(new Set(checked.doc.nodes.map((n) => n.id)).size).toBe(2);
  });

  it("refuses to overwrite an existing flow unless forced", async () => {
    const r = featureRepo("feature");
    const first = await createDraftFlow({ repoPath: r.dir, base: "main", head: "feature" });
    writeFileSync(first.file, "curated by hand\n");

    await expect(createDraftFlow({ repoPath: r.dir, base: "main", head: "feature" })).rejects.toThrow("already exists");
    expect(readFileSync(first.file, "utf8")).toBe("curated by hand\n");

    await createDraftFlow({ repoPath: r.dir, base: "main", head: "feature", force: true });
    expect(readFileSync(first.file, "utf8")).toContain("status: draft");
  });

  it("pins the commit as head when HEAD is detached", async () => {
    const r = featureRepo("feature");
    const sha = r.run("rev-parse", "HEAD");
    r.run("checkout", "-q", "--detach");

    const result = await createDraftFlow({ repoPath: r.dir, base: "main" });

    expect(result.doc.repos[0].head).toBe(sha);
    expect(result.file).toBe(resolve(r.run("rev-parse", "--show-toplevel"), ".flow-compare", `${sha.slice(0, 12)}.flow.yaml`));
  });
});

describe("checkFlow", () => {
  async function setup() {
    const r = repo();
    r.write("a.txt", lines(5));
    const base = r.commit("base");
    r.run("checkout", "-q", "-b", "feature");
    r.write("a.txt", lines(5).replace("line 3\n", "changed\n"));
    const head = r.commit("feature");
    const file = join(r.dir, "review.flow.yaml");
    const flow = {
      version: 1,
      title: "t",
      status: "curated",
      repos: [{ id: "app", path: ".", base: "main", head: "feature", baseSha: base, headSha: head }],
      nodes: [{ id: "a", repo: "app", file: "a.txt", remark: "changes line 3" }],
    };
    writeFileSync(file, stringify(flow));
    return { r, file, flow };
  }

  it("validates a flow at its pinned SHAs", async () => {
    const { file } = await setup();
    const checked = await checkFlow(file);
    expect(checked.issues).toEqual([]);
    expect(checked.changes.get("app")!.map((f) => f.path)).toEqual(["a.txt"]);
    expect(checked.doc.nodes[0].classification).toBeUndefined();
  });

  it.each(["core", "supporting", "context"])("loads and validates the %s node classification", async (classification) => {
    const { file, flow } = await setup();
    writeFileSync(file, stringify({ ...flow, nodes: [{ ...flow.nodes[0], classification }] }));
    const checked = await checkFlow(file);
    expect(checked.issues).toEqual([]);
    expect(checked.doc.nodes[0].classification).toBe(classification);
  });

  it.each(["hot", "Core", "", null, 2])("rejects invalid node classification %s with its field path", async (classification) => {
    const { file, flow } = await setup();
    writeFileSync(file, stringify({ ...flow, nodes: [{ ...flow.nodes[0], classification }] }));
    await expect(loadFlow(file)).rejects.toThrow("nodes.0.classification:");
  });

  it("warns when the head branch moved, but keeps validating the pinned diff", async () => {
    const { r, file } = await setup();
    r.write("b.txt", "later\n");
    r.commit("later");
    const checked = await checkFlow(file);
    expect(checked.issues).toHaveLength(1);
    expect(checked.issues[0]).toMatchObject({ severity: "warning", code: "stale" });
    expect(checked.changes.get("app")!.map((f) => f.path)).toEqual(["a.txt"]);
  });

  it("rejects documents that do not match the schema, with the failing path", async () => {
    const { r, flow } = await setup();
    const file = join(r.dir, "bad.flow.yaml");
    writeFileSync(file, stringify({ ...flow, nodes: [{ id: "a", repo: "app", file: "../outside.txt", remark: "r" }] }));
    await expect(loadFlow(file)).rejects.toThrow("nodes.0.file: must be a repository-relative path");
  });
});
