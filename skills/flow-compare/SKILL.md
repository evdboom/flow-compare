---
name: flow-compare
description: Create or curate a *.flow.yaml for one or more branches so the change can be reviewed along its flow (database to UI or back) in the Flow Compare VS Code extension. Use when asked to prepare or curate a flow review, flow document or review tour for a branch or pull request.
---

# Flow Compare: curate a flow document

A flow document groups every changed hunk into nodes, connects nodes with remarked edges and orders them into tours. `collect` writes a draft that follows the diff (one node per file, `status: draft`). Your job is to turn it into the code flow and set `status: curated`. The document is valid only when `validate` reports no errors.

## Tools

Use the `flow-compare` MCP server (`get_flow_format`, `create_draft_flow`, `collect_changes`, `validate_flow`) when it is available. Otherwise use the CLI:

```
flow-compare collect [repoPath] --base <ref> [--head <ref>]          # writes the draft
flow-compare collect [repoPath] --base <ref> [--head <ref>] --json   # changes and hunk ids
flow-compare validate <file.flow.yaml>
```

`base` and `head` accept a branch, tag or commit. For a pull request that is already merged, use base `<merge>^1` and head `<merge>` (merge or squash commit); for a rebase merge, use the commit before the first rebased commit as base.

If neither the MCP server nor the CLI is available (command not found),stop and tell the user how to install `flow-compare` using the README's installation instructions. If collection or validation fails to run, report the error and stop; never hand-write hunk ids or mark the document `curated` without successful validation.

## Steps

1. Read the format (`get_flow_format` or `docs/FORMAT.md`).
2. Start from the draft. If the user did not give one, create it with `create_draft_flow` (or `flow-compare collect`); the default location is `<repo>/.flow-compare/<head>.flow.yaml`.
   - Never overwrite an existing flow (`force`) without asking: it may already be curated.
   - If the given flow has `status: curated`, keep existing nodes, edges and tours and only add or adjust entries for hunks reported by `collect_changes` (or `collect --json`) that are missing or changed; ask before removing anything.
3. Gather context
   - Understand the purpose of the change and the overall flow it affects.
   - Identify the main components involved (database, API, UI, etc.).
   - If not already in your context ask the user about the purpose of the change and any relevant background information (GH issue, AZ DevOps work item, design document, etc.).
4. For multiple repos, create a draft per repo and merge them into one document: one `repos` entry per clone, `path` relative to the flow file.
5. Get hunk ids with `collect_changes` (or `collect --json`) and read the code with `git diff <baseSha> <headSha>` using the `baseSha` and `headSha` recorded in the draft/collection output (not branch names), matching hunks by their `@@` headers.
6. Make nodes per responsibility, not per file. Split a file into several nodes when its hunks serve different parts of the flow; use the whole file (no `hunks`) when all hunks serve one purpose. Replace the generated `Draft:` remarks with what changed in relation to the flow. Assign every curated node a `classification` using the rules below.
7. Put generated files, snapshots, formatting-only and tooling changes in `ignored` with a reason. Do not hide functional changes there.
8. Add edges for how the change travels: calls, data mapping, migrations, tests, configuration, cross-repo contracts. Every edge remark says what travels or how the target uses the source.
9. Add at least one tour that walks the main flow end to end (for example database to UI). Add separate tours for independent flows and for tests when that reads better.
10. Run `validate_flow` (or `flow-compare validate`) and fix every error. If validation reports hunk ids that no longer exist, re-run `collect_changes` (or `collect --json`) and reconcile. Repeat until `valid` is true; resolve `not-in-tour` warnings unless a node is deliberately standalone. Only then set `status: curated` and validate the final document again.

## Order tours for understanding

A tour is a guided review, not a file listing or a strict execution trace. Each step should give the reviewer enough context to understand the change, or lead directly to the step that explains it.

Use either approach where it reads naturally:

- Concept → usage: introduce what a concept is and why it exists, then show where and how it is used.
- Usage → explanation: show where the change needs a concept, then immediately explain what that concept is and why it is needed.

Keep the narrative coherent. Do not leave an unfamiliar concept unexplained while visiting unrelated configuration, interfaces, or plumbing. Remarks should explain why a change is needed and how it connects to the surrounding steps—not merely describe the diff.

## Classify nodes for an at-a-glance overview

Set `classification` on every node you curate or reconcile:

- `core`: the behavior, logic or contract that delivers the purpose of the change.
- `supporting`: changes required to enable or verify the core, such as interface plumbing, controller parameter forwarding or regression tests.
- `context`: related changes that explain the review but do not implement or enable its central behavior.

Identify the purpose of the change first, then select core nodes sparingly. Several nodes can be core when behavior spans implementations. Do not classify by file type, layer, line count or tour position: an interface, migration or test is core when changing it is itself the purpose of the work. Explain the responsibility and its connection to the purpose in the node's remark.

Split nodes by hunks when core logic and supporting plumbing in the same file serve different responsibilities. Do not use `context` instead of `ignored` for generated or formatting-only changes. Keep tour order focused on understanding; classification does not change navigation or review state. Drafts and existing documents may omit the field; omission means unclassified, not supporting.

## Rules

- Never invent hunk ids, paths or SHAs; take them from the draft or
  `collect_changes`.
- Remarks describe the change in relation to the flow, not the whole file.
- Keep node labels short (type or method name).
- Keep the flow in `.flow-compare` (ignored by git) unless the user asks otherwise, so it does not become part of the diff.
