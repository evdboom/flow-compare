---
name: flow-compare
description: Create or curate a *.flow.yaml for one or more branches so the change can be reviewed along its flow (database to UI or back) in the Flow Compare VS Code extension. Use when asked to prepare or curate a flow review, flow document or review tour for a branch or pull request.
---

# Flow Compare: curate a flow document

A flow document groups every changed hunk into nodes, connects nodes with
remarked edges and orders them into tours. `collect` writes a draft that
follows the diff (one node per file, `status: draft`). Your job is to turn
it into the code flow and set `status: curated`. The document is valid only
when `validate` reports no errors.

## Tools

Use the `flow-compare` MCP server (`get_flow_format`, `create_draft_flow`,
`collect_changes`, `validate_flow`) when it is available. Otherwise use the
CLI:

```
flow-compare collect [repoPath] --base <ref> [--head <ref>]          # writes the draft
flow-compare collect [repoPath] --base <ref> [--head <ref>] --json   # changes and hunk ids
flow-compare validate <file.flow.yaml>
```

## Steps

1. Read the format (`get_flow_format` or `docs/FORMAT.md`).
2. Start from the draft. If the user did not give one, create it with
   `create_draft_flow` (or `flow-compare collect`); the default location is
   `<repo>/.flow-compare/<head>.flow.yaml`. Never overwrite an existing flow
   (`force`) without asking: it may already be curated.
3. For multiple repos, create a draft per repo and merge them into one
   document: one `repos` entry per clone, `path` relative to the flow file.
4. Get hunk ids with `collect_changes` (or `collect --json`) and read the
   code with `git diff <baseSha> <headSha>`, matching hunks by their headers.
5. Make nodes per responsibility, not per file. Split a file into several
   nodes when its hunks serve different parts of the flow; use the whole file
   (no `hunks`) when all hunks serve one purpose. Replace the generated
   `Draft:` remarks with what changed in relation to the flow.
6. Put generated files, snapshots, formatting-only and tooling changes in
   `ignored` with a reason. Do not hide functional changes there.
7. Add edges for how the change travels: calls, data mapping, migrations,
   tests, configuration, cross-repo contracts. Every edge remark says what
   travels or how the target uses the source.
8. Add at least one tour that walks the main flow end to end (for example
   database to UI). Add separate tours for independent flows and for tests
   when that reads better.
9. Set `status: curated`, run `validate_flow` and fix every error. Repeat
   until `valid` is true; resolve `not-in-tour` warnings unless a node is
   deliberately standalone.

## Rules

- Never invent hunk ids, paths or SHAs; take them from the draft or
  `collect_changes`.
- Remarks describe the change in relation to the flow, not the whole file.
- Keep node labels short (type or method name).
- Keep the flow in `.flow-compare` (ignored by git) unless the user asks
  otherwise, so it does not become part of the diff.
