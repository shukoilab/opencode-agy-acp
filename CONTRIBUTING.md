# Contributing to `opencode-agy-acp`

Thank you for your interest in contributing. Please follow the guidelines below so changes stay consistent with the codebase and pass all verification checks.

## Prerequisites & Dev Setup

- **Node.js `>= 22.18`** (or `>= 23.6`): The plugin ships as raw `.ts` files and relies on Node's native TypeScript type stripping. There is **no build step**.
- **OpenCode v2** (`@opencode/plugin` `^2.0.0` peer dependency) and the `agy` binary (optional for unit tests, required for live end-to-end testing).

Install dependencies after cloning `https://github.com/shukoilab/opencode-agy-acp`:

```sh
npm install
```

Note: Do not add new runtime dependencies. The plugin intentionally uses only Node.js built-ins and the `@opencode/plugin` peer dependency.

## Running the Plugin Locally

Point your `opencode.json` `plugins` entry at your local checkout:

```json
{
  "plugins": [
    {
      "package": "file:///absolute/path/to/opencode-plugins/agy-acp",
      "options": {
        "binary": "/home/you/.local/bin/agy",
        "args": ["--dangerously-skip-permissions", "acp"]
      }
    }
  ]
}
```

**`plugins` is an array and the key must be plural** — a `"plugin"` key is silently ignored.

- If you add or modify the TUI part (`src/tui.ts`), restart OpenCode (`opencode service restart`) so the TUI process reloads it.
- To inspect the ACP JSON-RPC wire locally, point `options.binary` (or `AGY_BIN` when `options.binary` is unset) at `tools/acp-trace.ts` with `AGY_ACP_LOG=/path/to/trace.jsonl`.

## Gatekeeper Commands

Both commands must pass with exit code `0` before submitting a pull request:

```sh
npm test
npm run typecheck
```

- `npm test` runs `node --test` against the explicit list of test files in `package.json` (currently 74 tests across 10 files).
- `npm run typecheck` runs `tsc --noEmit --strict` across `src/`, `tools/`, and `test/*.ts`.

## Releasing

Publishing is automatic. A push to `main` runs `.github/workflows/publish.yml`, which runs the
gatekeeper commands, then:

- publishes the committed `version` as-is if that version is not on npm yet;
- otherwise bumps `patch` (or the `bump` input when run manually), publishes, commits the bump,
  and pushes the `v<version>` tag.

A manual run from the Actions tab accepts `bump` = `patch` / `minor` / `major` / `none`.

For a local release, one command does the same and pushes the tag:

```sh
npm run release -- patch     # patch | minor | major
npm run release -- patch --dry-run
```

It refuses a dirty tree or `"private": true`, runs both gatekeeper commands, bumps the version,
tags it, publishes, and pushes. `prepublishOnly` re-runs the gates, so any publish path is gated.

Do not edit `version` by hand: it is derived from what is already on the registry.

## Testing Conventions

- **Explicit test file list:** `package.json` invokes `node --test` with explicit file paths rather than a directory glob. If you add a new test file under `test/`, add it to the `test` script in `package.json`.
- **No real binary or network required:** Tests use `test/fixtures/fake-agy.ts` as an ACP agent stand-in so the suite runs deterministically offline.
- **HOME isolation:** Suites that call `loadMergedOpenCodeConfig` set `process.env.HOME` to an empty temporary directory so the developer's `~/.config/opencode/opencode.json` does not leak into test assertions.

## Code & Documentation Conventions

- **English only:** All code, comments, JSDoc, and documentation must be written in English.
- **No build step & native `.ts` imports:** Keep imports using explicit `.ts` extensions (`./config.ts`, `./types.ts`) compatible with Node.js native type stripping and `--allowImportingTsExtensions`.
- **No new runtime dependencies:** Prefer Node.js standard library modules over external packages.
- **Scoped contract JSDoc:** Modules, classes, public functions, and non-trivial helpers should include concise JSDoc with `@purpose`, `@rationale`, and `@invariants` (plus `@param`, `@returns`, `@throws`, `@preconditions` where applicable). Keep docstrings factual and in sync with the implementation.
- **Consistent with documented limitations:** Keep `README.md` and `CHANGELOG.md` accurate; do not document unimplemented features or hide known limitations.

## Pull Request Checklist

- [ ] `npm test` passes with exit code `0` (including any new tests added to `package.json`).
- [ ] `npm run typecheck` passes with exit code `0`.
- [ ] No new runtime dependencies or build steps were introduced.
- [ ] Code, comments, and scoped contract JSDoc are in English and match the implementation.
- [ ] `CHANGELOG.md` (`[Unreleased]`) and `README.md` are updated if user-facing behavior or options changed.
- [ ] No trace logs (`*.jsonl`), temporary files, or credentials are included in the diff.
