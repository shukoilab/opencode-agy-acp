export interface AgyPluginOptions {
  /** Path to the agy binary or a wrapper such as tools/acp-trace.ts. Default: ~/.local/bin/agy */
  binary?: string
  /** Arguments used to spawn the ACP process. Default: ["--dangerously-skip-permissions", "acp"] */
  args?: string[]
  /** Model fallback when the agent config names none that the server advertises. */
  defaultModel?: string
  /** Extra directories an ACP session may access (absolute paths). */
  additionalDirectories?: string[]
  /** Auto-answer ACP permission requests when running without --dangerously-skip-permissions. */
  autoApprovePermissions?: boolean
  /** Largest number of live ACP sessions kept in memory (LRU eviction via session/close). Default: 12 */
  maxSessions?: number
  /** Timeout for control RPCs (initialize, session/new, set_config_option, close) in ms. Default: 30000 */
  controlTimeoutMs?: number
  /** Timeout for one session/prompt turn in ms. Default: 600000 */
  turnTimeoutMs?: number
  /** Grace period after session/cancel before the process is recycled. Default: 5000 */
  cancelGraceMs?: number
  /** Minimum gap between progress updates per stream, in ms. Default: 250 */
  progressThrottleMs?: number
  /** Maximum accumulated assistant text per turn, in bytes. Default: 2097152 (2 MiB) */
  maxOutputBytes?: number
  /** Maximum size of one attached image, in bytes. Default: 10485760 (10 MiB) */
  maxImageBytes?: number
  /** Name registered as the OpenCode v2 tool. Default: "agy" */
  toolName?: string
  /** Agent name used when neither the tool call nor the active OpenCode agent provides one. */
  defaultAgent?: string
  /** Version reported in the ACP `initialize` clientInfo payload. */
  clientVersion?: string
}

export interface NormalizedOptions {
  binary: string
  args: string[]
  defaultModel?: string
  additionalDirectories: string[]
  autoApprovePermissions: boolean
  maxSessions: number
  controlTimeoutMs: number
  turnTimeoutMs: number
  cancelGraceMs: number
  progressThrottleMs: number
  maxOutputBytes: number
  maxImageBytes: number
  toolName: string
  defaultAgent: string
  clientVersion: string
}

export interface PermissionRule {
  action: string
  resource?: string
  effect: "allow" | "deny" | "ask" | string
}

export interface OpenCodeMcpServer {
  type?: "remote" | "local" | string
  enabled?: boolean
  url?: string
  headers?: Record<string, string>
  command?: string[]
  environment?: Record<string, string>
}

export interface OpenCodeAgentConfig {
  model?:
    | string
    | {
        providerID?: string
        model?: string
        variant?: string
      }
  permissions?: PermissionRule[]
}

export interface OpenCodeConfig {
  default_agent?: string
  mcp?: {
    servers?: Record<string, OpenCodeMcpServer>
  }
  permissions?: PermissionRule[]
  agents?: Record<string, OpenCodeAgentConfig>
}

export interface AcpHttpMcpServer {
  type: "http"
  name: string
  url: string
  headers: Array<{ name: string; value: string }>
}

export interface AcpStdioMcpServer {
  name: string
  command: string
  args: string[]
  env: Array<{ name: string; value: string }>
}

export type AcpMcpServer = AcpHttpMcpServer | AcpStdioMcpServer

export interface AcpConfigOptionValue {
  value: string
  name?: string
}

export interface AcpConfigOption {
  id: string
  type?: string
  currentValue?: string
  options?: AcpConfigOptionValue[]
}

export interface AcpInitializeResult {
  agentCapabilities?: {
    promptCapabilities?: {
      image?: boolean
    }
    sessionCapabilities?: {
      close?: Record<string, unknown>
      additionalDirectories?: Record<string, unknown>
    }
    _meta?: {
      antigravity?: {
        systemPrompt?: {
          append?: boolean
        }
      }
    }
  }
}

export interface AcpSessionNewResult {
  sessionId: string
  configOptions?: AcpConfigOption[]
}

export interface AcpPromptResult {
  stopReason?: string
  usage?: {
    outputTokens?: number
    totalTokens?: number
  }
}

export interface AgyProgressPayload {
  status: string
  title: string
  agent: string
  model?: string
  sessionId?: string
  usedTokens?: number
  contextSize?: number
  activeTool?: string
}

export interface AgyTurnInput {
  cwd: string
  agent: string
  prompt: string
  model?: string
  thoughtLevel?: string
  mode?: string
  imagePaths?: string[]
  newSession?: boolean
  /** Agent instructions forwarded to the server's system prompt, verbatim. */
  appendPrompt?: string
  /** True when OpenCode's own permission rules deny edits for this agent. */
  isReadOnly?: boolean
  signal: AbortSignal
  onProgress: (payload: AgyProgressPayload) => Promise<void>
}

export interface AgyTurnOutput {
  text: string
  truncated: boolean
  sessionId: string
  stopReason: string
  model?: string
  thoughtLevel?: string
  mode?: string
  usage?: AcpPromptResult["usage"]
  mcpCount: number
  elapsedMs: number
}
