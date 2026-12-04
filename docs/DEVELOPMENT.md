# Development

The [main README](../README.md) covers extension installation and usage. This guide covers repository maintenance. CI uses Node.js 22 and runs on Linux, Windows and macOS.

## Build and test

Run these commands from the repository root:

```powershell
npm ci
npm run typecheck
npm test
npm run build
node --test scripts/dependabot-auto-approve.test.cjs
npm run test:e2e -w flow-compare-vscode
```

The extension integration tests download VS Code when needed and use a temporary repository and user-data profile. The runner removes both after the test host exits. Set `VSCODE_EXECUTABLE` to use an existing VS Code executable instead:

```powershell
$env:VSCODE_EXECUTABLE = "<path-to-Code.exe>"
npm run test:e2e -w flow-compare-vscode
```

On Linux, run the integration tests under `xvfb-run -a` when a display server is not available, as in [CI](../.github/workflows/ci.yml).

## Bundled agent instructions

[skills/flow-compare/SKILL.md](../skills/flow-compare/SKILL.md) is the canonical workflow. The extension build copies it into `dist/skills/flow-compare/SKILL.md`, which is registered through `contributes.chatSkills` and included in the VSIX. The CLI bundles the same source for the read-only MCP `get_instructions` tool.

Edit the canonical file, then rebuild. Do not edit the generated copy or maintain separate instruction text for MCP. Updating the extension distributes both versions together.

`npm test` runs the core suite, CLI MCP integration tests and graph focus tests. The MCP tests verify the complete instruction payload and fallback guidance without changing existing result payloads; the extension-host tests verify the registered skill file matches the canonical source, classification labels in tour and loose-node rows, graph classification messages, and independence from review state.

## Dependabot automation

Dependabot updates for npm and GitHub Actions, including major versions, can receive automatic approval and squash auto-merge. The privileged [approval workflow](../.github/workflows/dependabot-auto-merge.yml) checks out the trusted base commit, not the PR head, and runs the [approval policy](../scripts/dependabot-auto-approve.cjs).

The policy requires:

- A local `dependabot/` branch and a Dependabot-authored event and PR targeting the default branch.
- The pinned, active branch ruleset, with creation, update and deletion restrictions. Its only bypass actor must be the Dependabot integration.
- Default-branch rules requiring stale-review dismissal, an approval, up-to-date branches and all three platform test/build checks from GitHub Actions.
- A successful Dependabot `create` event recorded by the [branch-provenance workflow](../.github/workflows/dependabot-branch-provenance.yml) after the audited ruleset timestamp.
- Dependabot-authored commits with valid GitHub signatures and no unexpected committers.
- An unchanged PR head throughout verification. Approval and the auto-merge request target that verified head.

Enable repository auto-merge and **Allow GitHub Actions to create and approve pull requests**. Keep the default workflow token permissions read-only; the approval workflow declares its own required permissions. Required CI checks and unresolved review conversations continue to block merging.

An administrator must re-audit the Dependabot ruleset's bypass actors after any edit, then update the ID and timestamp pinned in the policy and its test fixture. Workflow tokens cannot inspect the bypass actor list, so an unexpected timestamp fails closed.

The provenance workflow must be on the default branch before Dependabot creates its branches. Existing branches without a trusted creation record require manual review or recreation by Dependabot; enabling auto-merge alone does not make them eligible.

## Extension publishing

Publish a GitHub Release with a stable `vX.Y.Z` or `X.Y.Z` tag. The [release workflow](../.github/workflows/release.yml) validates the version, checks out that tag, tests and builds the packages, sets the extension version for packaging and attaches a versioned VSIX to the release.

Marketplace publishing uses the repository secret `VSCODE_EXTENSION_PAT`, containing a publishing PAT for the `option-a` publisher. A missing secret fails the publishing job; the packaged VSIX remains attached to the GitHub Release.
