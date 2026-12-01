# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `npm run release -- <patch|minor|major>` (`scripts/release.mjs`) bumps the version, runs the
  gatekeepers, publishes, and pushes the tag; `--dry-run` exercises the whole path without
  changing anything.
- `prepublishOnly` runs `npm test && npm run typecheck`, so every publish path is gated.
- `.github/workflows/publish.yml` publishes on every push to `main`: it gates, then publishes the
  committed version if npm does not have it yet, otherwise bumps `patch` (or the `bump` input),
  publishes with provenance, and pushes the `v<version>` tag. A manual run accepts
  `patch`/`minor`/`major`/`none`.
- README documents a ready-to-paste `/agy` slash command with the reasoning behind each
  requirement, and `test/readme-command.test.ts` keeps that copy honest (single call, no `agent`,
  context must be pasted into `$ARGUMENTS`).
- `test/release-config.test.ts` keeps the package publishable (no `"private": true`, runtime-only
  `files`, exported entrypoints present) and the release script's argument handling honest.
- `test/tool-schema.test.ts` guards the tool schema: every `agy` parameter must keep a real,
  caller-facing description, and the tool must state that `agy` cannot see the conversation.
- `test/model-variant.test.ts` covers `<model-id>-<level>` splitting, including provider-prefixed
  ids and ids whose dash-tail is not a reasoning level.

### Changed

- README rewritten as a research record: what contract is reconstructed, what crosses the wire,
  and nine verified limitations with their evidence. Installation now uses
  `opencode plugin add opencode-agy-acp@latest` instead of a local `file://` path, and personal
  setup material is gone.
- `package.json` is now publishable: `name`, `description`, `keywords`, `engines` and a `files`
  allowlist, so tests are no longer shipped in the tarball (23 files -> 11).
- Tool and parameter descriptions rewritten for any model, not just the author: when to call it,
  that `prompt` must be self-contained, that it should be called once per task, and the accepted
  forms and precedence of `model`, `thought_level` and `mode`.
- The `prompt` validation error now explains how to call the tool instead of only naming the field.

### Fixed

- Suffixed model ids are split into the base model plus `thought_level` before being applied, so
  `gemini-4-hydrogen-low` is set as `gemini-4-hydrogen` at level `low` instead of being reported
  as unsupported. Precedence: explicit `thought_level` > model suffix > agent variant.
- `test/fixtures/fake-agy.ts` now honours `session/set_config_option` per session, so tests observe
  the applied config instead of a fixed snapshot.
- Documentation: the plugin key is `plugins` (array), not `plugin` — a singular key is silently
  ignored. Installation now documents how to enumerate the model values `agy` actually accepts.

## [1.0.0] - 2026-12-01

### Added

- OpenCode v2 plugin (`src/index.ts`) exposing the native Google Antigravity runtime (`agy acp`) as a configurable tool (`agy` by default) over newline-delimited JSON-RPC 2.0 stdio transport (`src/acp-client.ts`).
- Single long-lived `agy acp` process model with LRU session reuse keyed by `cwd::agent` and invalidated by a SHA-256 fingerprint of `cwd`, agent, prompt, MCP servers, and `additionalDirectories`.
- Zed-identical ACP `initialize` handshake payload (`protocolVersion: 1` and mirrored client capabilities) with configurable `clientVersion` (`clientInfo.version`).
- Per-session agent system prompt forwarding (`Agent.Info.system` and `instructions.selected`) via `_meta.antigravity.systemPrompt.append` rather than rewriting or prefixing prompts locally.
- Per-agent MCP server filtering from `opencode.json` (`mcp.servers`) using global and agent permission rules.
- Workspace-confined `image_paths` support with `maxImageBytes` validation and `promptCapabilities.image` enforcement.
- Distinct progress states (`initializing`, `warning`, `requesting`, `thinking`, `streaming`, `completed`, `cancelled`), including `requesting` before the first streamed token and mapping `agent_thought_chunk` to `thinking` progress without leaking thoughts into final output.
- TUI plugin part (`src/tui.ts`) subscribing to `session.tool.progress` for `opencode.agy-acp` events and displaying status-transition toasts with 3 s coalescing for non-terminal statuses.
- Standalone transparent ACP validation proxy (`tools/acp-trace.ts`) and pure structural ACP v1 validator (`tools/acp-validate.ts`) supporting `AGY_REAL_BIN`, `AGY_ACP_LOG` (with redaction of inline payloads over 512 bytes), and `AGY_ACP_STRICT`.

### Fixed

- Unsupported `model`, `thought_level`, and `mode` values not offered by the server in `configOptions` are now reported as a combined `warning` progress instead of being silently dropped, with ladder fallback (such as `max -> xhigh -> high` for `thought_level`).
- Read-only mode detection is derived dynamically from OpenCode permission rules (an effective `edit` rule on `*` with `effect: "deny"`) instead of a hardcoded agent name list.

[Unreleased]: https://github.com/shukoilab/opencode-agy-acp/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/shukoilab/opencode-agy-acp/releases/tag/v1.0.0
