# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| 1.0.x | Yes |
| < 1.0.0 | No |

## Reporting a Vulnerability

**Do not open a public issue for security vulnerabilities.**

Please report suspected vulnerabilities privately using one of the following channels:

- **GitHub Security Advisories:** https://github.com/shukoilab/opencode-agy-acp/security/advisories/new
- **Email:** `shukoilab@proton.me`

### What to Include

To help triage and reproduce the issue quickly, include:

- The affected plugin version (from `package.json`), Node.js version, OpenCode version, and `agy` binary version.
- A clear description of the vulnerability and its potential impact.
- Minimal reproduction steps or a proof-of-concept configuration/input.
- Relevant logs or error output with any credentials, tokens, headers, or private prompts redacted.

### Response Expectations

Reports are reviewed on a best-effort basis; no response-time guarantee is made. Please allow reasonable time to investigate, develop, and verify a fix before disclosing details publicly.

## Security Scope & Trust Boundaries

`opencode-agy-acp` bridges OpenCode v2 to a local `agy acp` child process over stdio. The following surfaces are in scope for security reports:

1. **Local binary execution (`binary` / `args`):**
   The plugin spawns a local binary configured via `options.binary` (or `AGY_BIN`, defaulting to `~/.local/bin/agy`) with `options.args` (or `AGY_ARGS`, defaulting to `["--dangerously-skip-permissions", "acp"]`). Unintended command/argument injection or unsafe environment handling around process spawning is in scope.
2. **Agent system prompt forwarding:**
   OpenCode's `Agent.Info.system` and `instructions.selected` are forwarded verbatim to the ACP server via `_meta.antigravity.systemPrompt.append`. Issues that leak prompts across unintended agents or sessions, or bypass session fingerprinting/isolation, are in scope.
3. **MCP server definition passthrough:**
   `mcp.servers` entries from `opencode.json` (filtered by global and per-agent permission rules) are passed through to `session/new`, including configured `headers` and `env` values. Bypassing per-agent MCP permission filtering or leaking MCP credentials in logs/errors is in scope.
4. **Workspace-confined image reading (`image_paths`):**
   `image_paths` are resolved relative to the workspace directory, checked via realpath confinement, and capped by `maxImageBytes`. Any path-traversal bypass allowing reads outside the workspace (or escaping `additionalDirectories` / symlink checks) is in scope.
5. **Trace proxy & wire transcripts (`tools/acp-trace.ts`):**
   When `AGY_ACP_LOG` is set, `tools/acp-trace.ts` appends JSONL wire transcripts (`{direction, index, line}`) to the configured path. While inline payloads over 512 bytes (such as base64 image data) are replaced with `<redacted>`, **`AGY_ACP_LOG` transcripts may still contain full user prompts, agent system prompts, tool arguments, and model responses**. Protect log files with restrictive file permissions and never commit or share unredacted transcripts.
