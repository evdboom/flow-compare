# Flow document format (version 1)

A flow document (`*.flow.yaml`) describes how the changes between a base and
a head revision (branch, tag or commit) in one or more repositories connect,
so a reviewer can follow them in a logical order instead of alphabetically.
`flow-compare validate` checks it deterministically against the real git diff.

```yaml
version: 1
title: Transactiestelsel - boeking aanmaken
description: Optional context for the reviewer.
status: curated             # draft (from collect) | curated (refined into the code flow)
repos:
  - id: socrates            # used by nodes and ignored entries
    path: .                 # local clone, absolute or relative to this file
    base: master            # branch, tag or commit the change targets
    head: feature/x         # branch, tag or commit under review
    baseSha: <40 hex>       # merge base of base and head (from collect)
    headSha: <40 hex>       # head commit (from collect)
nodes:
  - id: ctrl                # letters, digits, '_', '.', '-'
    repo: socrates
    file: Socrates/Api/Controllers/BoekingController.cs
    hunks: [3f2a9c01be44]   # optional; omit to cover the whole file
    label: BoekingController.Post   # optional short display name
    classification: supporting    # optional: core | supporting | context
    remark: Accepts the new BoekingDto and passes it to BoekingBL.Maak.
edges:
  - from: ctrl
    to: bl
    kind: calls             # calls | uses | tests | maps-to | migrates | configures | contract | documents
    remark: BoekingDto travels unchanged; the controller adds the tenant.
tours:
  - id: ui-to-db
    title: From button to database
    steps: [ctrl, bl, mapping, migration]
ignored:
  - repo: socrates
    file: Socrates/Generated/Snapshot.cs
    hunks: [9d1e0f2a3b4c]   # optional; omit to ignore the whole file
    reason: Regenerated snapshot
```

Multiple repos are supported: add one `repos` entry per clone and let nodes
in different repos connect through edges (for example `kind: contract`).

The graph displays the YAML `title`. The VS Code sidebar uses the filename
without `.flow.yaml`, for example **Flow Compare: feature-name**.

## Draft and curated

`flow-compare collect` (or the MCP tool `create_draft_flow`) writes a draft
to `<repo>/.flow-compare/<head>.flow.yaml`. The folder holds a `.gitignore`
with `*`, so flows stay out of the branch. A draft has one node per changed
file covering all its hunks, a generated remark (status, hunk count, lines
added and removed), no edges or tours, and `status: draft`.

Curating turns it into a flow: split nodes by responsibility using hunk ids,
move generated and formatting-only changes to `ignored`, add edges and tours,
write remarks about the change, and set `status: curated`.

## Node classifications

`classification` identifies a node's role in the change, independently of
tour order and review state.

| Value | Meaning |
|---|---|
| `core` | The behavior, logic or contract that delivers the purpose of the change. |
| `supporting` | Changes required to enable or verify the core, such as parameter forwarding, interface plumbing or regression tests. |
| `context` | Related changes that help explain the review but do not implement or enable its central behavior. |

Classify the responsibility, not the file type or diff size. An interface,
migration or test can be core when it is itself the purpose of the change.
Several nodes can be core when the behavior spans implementations. Use node
remarks to explain the choice; split nodes by hunks when their responsibilities
differ.

The field is optional. Nodes without it are unclassified, not implicitly
supporting or context. Collection leaves it unset; agents assign it during
curation. Version 1 documents without classifications remain valid.

In the list and graph, a star (★) before the node name marks Core nodes.
Support (`supporting`) and Context nodes have no marker; their classification appears in tooltips and node details.
List icons and graph markers show review state; the selected node's border
uses the theme's focus color, independently of the tour filter. Classification does not
reorder tours, change hunk coverage or invalidate recorded reviews.

## Rules checked by `validate`

- Every hunk of every changed file is covered by at least one node or
  ignored entry. Files without hunks (binary, pure rename) must be covered
  without a `hunks` list.
- Nodes and ignored entries refer to a known repo, a changed file and
  existing hunk ids. A hunk may be in several nodes.
- Edge ends and tour steps refer to existing nodes; edges do not point to
  themselves. Repo, node and tour ids are unique.
- Warning when tours exist but a node is in none of them.
- When present, node `classification` must be `core`, `supporting` or `context`.
- Warning `draft` while `status` is `draft`.
- Warning when `head` moved or the merge base with `base` changed since the
  SHAs were pinned. A `head` given as a commit SHA never moves; a tag moves
  only when it is re-created. The diff is always taken at the pinned SHAs.

## Hunk ids

Hunk ids come from `collect`. An id is a hash of the file path and the
changed lines, so it survives line shifts but changes when the hunk content
changes. Diffs use three lines of context, like GitHub. Diff settings from
git config (algorithm, inter-hunk context, textconv) are ignored, so the same
SHAs give the same hunk ids on every machine.

## Writing good remarks

- Node remark: what changed in this file and why, in one or two sentences.
- Edge remark: what travels from `from` to `to` (data, call, contract) or
  how `to` uses `from`. Mention the type or method when it helps.
- Tours: order steps so each step builds on the previous one, for example
  database to UI or UI to database.
