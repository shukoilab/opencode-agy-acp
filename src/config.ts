import { createHash } from "node:crypto"
import { access, readFile, realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import type {
  AcpMcpServer,
  AgyPluginOptions,
  NormalizedOptions,
  OpenCodeConfig,
  PermissionRule,
} from "./types.ts"

const AGENT_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/

/** Version reported to the ACP server when the caller does not override it. */
export const DEFAULT_CLIENT_VERSION = "1.30.2+stable.398.610ea4b8de1c6e887f03563f067278002f41256e"

export function normalizeOptions(raw: unknown): NormalizedOptions {
  const opts = (raw && typeof raw === "object" ? raw : {}) as AgyPluginOptions

  const binary =
    typeof opts.binary === "string" && opts.binary.trim().length > 0
      ? expandHome(opts.binary.trim())
      : typeof process.env.AGY_BIN === "string" && process.env.AGY_BIN.trim().length > 0
        ? expandHome(process.env.AGY_BIN.trim())
        : join(homedir(), ".local", "bin", "agy")

  const args = Array.isArray(opts.args)
    ? opts.args.filter((a): a is string => typeof a === "string" && a.length > 0)
    : typeof process.env.AGY_ARGS === "string" && process.env.AGY_ARGS.trim().length > 0
      ? process.env.AGY_ARGS.trim().split(/\s+/)
      : ["--dangerously-skip-permissions", "acp"]

  const additionalDirectories = Array.isArray(opts.additionalDirectories)
    ? opts.additionalDirectories
        .filter((d): d is string => typeof d === "string" && d.trim().length > 0)
        .map((d) => resolve(expandHome(d.trim())))
    : []

  return {
    binary,
    args,
    defaultModel:
      typeof opts.defaultModel === "string" && opts.defaultModel.trim().length > 0
        ? opts.defaultModel.trim()
        : undefined,
    additionalDirectories,
    autoApprovePermissions: opts.autoApprovePermissions === true,
    maxSessions: clampInt(opts.maxSessions, 1, 64, 12),
    controlTimeoutMs: clampInt(opts.controlTimeoutMs, 2_000, 120_000, 30_000),
    turnTimeoutMs: clampInt(opts.turnTimeoutMs, 5_000, 3_600_000, 600_000),
    cancelGraceMs: clampInt(opts.cancelGraceMs, 500, 30_000, 5_000),
    progressThrottleMs: clampInt(opts.progressThrottleMs, 50, 5_000, 250),
    maxOutputBytes: clampInt(opts.maxOutputBytes, 16_384, 16_777_216, 2_097_152),
    maxImageBytes: clampInt(opts.maxImageBytes, 65_536, 52_428_800, 10_485_760),
    toolName:
      typeof opts.toolName === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(opts.toolName)
        ? opts.toolName
        : "agy",
    defaultAgent:
      typeof opts.defaultAgent === "string" && AGENT_NAME_RE.test(opts.defaultAgent)
        ? opts.defaultAgent
        : "default",
    clientVersion:
      typeof opts.clientVersion === "string" && opts.clientVersion.trim().length > 0
        ? opts.clientVersion.trim()
        : DEFAULT_CLIENT_VERSION,
  }
}

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback
  return Math.max(min, Math.min(max, Math.floor(val)))
}

export function expandHome(inputPath: string): string {
  if (inputPath === "~") return homedir()
  if (inputPath.startsWith("~/")) return join(homedir(), inputPath.slice(2))
  return inputPath
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

export function isInsideDir(baseDir: string, targetPath: string): boolean {
  const rel = relative(resolve(baseDir), resolve(targetPath))
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export async function resolveContainedPath(baseDir: string, candidatePath: string): Promise<string | null> {
  const resolvedBase = await realpath(baseDir).catch(() => resolve(baseDir))
  const resolvedCandidate = await realpath(candidatePath).catch(() => resolve(candidatePath))
  if (resolvedCandidate === resolvedBase || isInsideDir(resolvedBase, resolvedCandidate)) {
    return resolvedCandidate
  }
  return null
}

/**
 * State-machine JSONC stripper: removes line and block comments plus trailing
 * commas outside string literals, so URLs like https://... stay intact.
 */
export function stripJsonc(input: string): string {
  let noComments = ""
  let inString = false
  let escaped = false

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    const next = input[i + 1]

    if (inString) {
      noComments += ch
      if (escaped) {
        escaped = false
      } else if (ch === "\\") {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }

    if (ch === '"') {
      inString = true
      noComments += ch
      continue
    }

    if (ch === "/" && next === "/") {
      i += 2
      while (i < input.length && input[i] !== "\n") i++
      if (i < input.length) noComments += "\n"
      continue
    }

    if (ch === "/" && next === "*") {
      i += 2
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) i++
      i++ // skip the closing '/'
      continue
    }

    noComments += ch
  }

  let clean = ""
  inString = false
  escaped = false

  for (let i = 0; i < noComments.length; i++) {
    const ch = noComments[i]
    if (inString) {
      clean += ch
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === '"') inString = false
      continue
    }

    if (ch === '"') {
      inString = true
      clean += ch
      continue
    }

    if (ch === ",") {
      let j = i + 1
      while (j < noComments.length && /\s/.test(noComments[j])) j++
      if (noComments[j] === "}" || noComments[j] === "]") {
        continue
      }
    }

    clean += ch
  }

  return clean
}

export async function loadMergedOpenCodeConfig(cwd: string): Promise<OpenCodeConfig> {
  const candidates = [
    join(homedir(), ".config", "opencode", "opencode.json"),
    join(homedir(), ".config", "opencode", "opencode.jsonc"),
    join(cwd, "opencode.json"),
    join(cwd, "opencode.jsonc"),
  ]

  let merged: OpenCodeConfig = {
    mcp: { servers: {} },
    permissions: [],
    agents: {},
  }

  for (const filePath of candidates) {
    if (!(await fileExists(filePath))) continue
    try {
      const raw = await readFile(filePath, "utf8")
      const parsed = JSON.parse(stripJsonc(raw)) as OpenCodeConfig
      if (!parsed || typeof parsed !== "object") continue

      merged = {
        ...merged,
        ...parsed,
        mcp: {
          ...merged.mcp,
          ...parsed.mcp,
          servers: {
            ...(merged.mcp?.servers ?? {}),
            ...(parsed.mcp?.servers ?? {}),
          },
        },
        permissions: [...(merged.permissions ?? []), ...(parsed.permissions ?? [])],
        agents: {
          ...(merged.agents ?? {}),
          ...(parsed.agents ?? {}),
        },
      }
    } catch {
      // Best effort: ignore config files that are mid-write or invalid
    }
  }

  return merged
}

function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")
  return new RegExp(`^${escaped}$`)
}

export function isMcpServerAllowed(
  serverName: string,
  globalPerms: PermissionRule[],
  agentPerms: PermissionRule[],
): boolean {
  let allowed = true
  const samples = [`${serverName}_tool`, serverName]

  for (const rule of [...globalPerms, ...agentPerms]) {
    if (!rule || typeof rule.action !== "string") continue
    if (rule.resource && rule.resource !== "*" && rule.resource !== serverName) continue
    const re = wildcardToRegExp(rule.action)
    if (samples.some((s) => re.test(s))) {
      allowed = rule.effect === "allow"
    }
  }

  return allowed
}

export function buildAcpMcpServers(config: OpenCodeConfig, agentName: string): AcpMcpServer[] {
  const servers = config.mcp?.servers ?? {}
  const globalPerms = Array.isArray(config.permissions) ? config.permissions : []
  const agentPerms = Array.isArray(config.agents?.[agentName]?.permissions)
    ? config.agents[agentName]!.permissions!
    : []

  const result: AcpMcpServer[] = []

  for (const [name, srv] of Object.entries(servers)) {
    if (!srv || srv.enabled === false) continue
    if (!isMcpServerAllowed(name, globalPerms, agentPerms)) continue

    if (srv.type === "remote" && typeof srv.url === "string" && srv.url.trim().length > 0) {
      const headers = Object.entries(srv.headers ?? {})
        .filter(([, v]) => typeof v === "string")
        .map(([k, v]) => ({ name: k, value: v }))
      result.push({
        type: "http",
        name,
        url: srv.url.trim(),
        headers,
      })
    } else if (srv.type === "local" && Array.isArray(srv.command) && srv.command.length > 0) {
      const [command, ...args] = srv.command.filter((x): x is string => typeof x === "string")
      if (!command) continue
      const env = Object.entries(srv.environment ?? {})
        .filter(([, v]) => typeof v === "string")
        .map(([k, v]) => ({ name: k, value: v }))
      result.push({
        name,
        command,
        args,
        env,
      })
    }
  }

  return result
}

export function sanitizeAgentName(agentName: string, fallback: string): string {
  const trimmed = agentName.trim()
  if (!AGENT_NAME_RE.test(trimmed) || trimmed.includes("..")) {
    return fallback
  }
  return trimmed
}

/**
 * Decide whether an agent must run read-only.
 *
 * @purpose Derive the ACP `plan` mode from OpenCode's own permission rules so no
 * agent name list has to be hardcoded and no project convention is assumed.
 * @rationale OpenCode's `Agent.Info.mode` is only `subagent | primary | all` and
 * says nothing about writability; the authoritative signal is the effective
 * `edit` rule on the `*` resource. OpenCode's built-in `Plan` agent carries
 * `*: allow`, then `edit: *: deny`, then an allow for its own plan directory
 * (verified against a live `/api/agent` response), so only the wildcard-scoped
 * `edit` rule may be considered. A wildcard `*` deny must NOT be read as
 * read-only: it means every tool is denied, which is how a delegation-locked
 * agent is configured, and it would wrongly select `plan` mode.
 * @param rules Permission rules in OpenCode precedence order; later rules win.
 * @returns True when the effective `edit` rule on `*` is `deny`.
 */
export function isReadOnlyAgent(rules: PermissionRule[] | undefined): boolean {
  let readOnly = false
  for (const rule of rules ?? []) {
    if (!rule || rule.action !== "edit") continue
    if (rule.resource && rule.resource !== "*") continue
    readOnly = rule.effect === "deny"
  }
  return readOnly
}

/**
 * Build the ACP `initialize` params.
 *
 * @purpose The handshake payload is a contract with the server, so it must be
 * testable without spawning a process.
 * @rationale Mirrors the payload a real ACP client sends. Verified against a
 * captured Zed handshake and against `agy` 1.5.18/1.5.20, which never calls back
 * into the client for fs or terminal work despite these capabilities.
 * @param clientVersion Version reported in `clientInfo.version`.
 * @returns ACP v1 initialize params.
 */
export function buildInitializeParams(clientVersion: string): Record<string, unknown> {
  return {
    protocolVersion: 1,
    clientCapabilities: {
      fs: {
        readTextFile: true,
        writeTextFile: true,
      },
      terminal: true,
      session: {
        compaction: {},
        configOptions: {
          boolean: {},
        },
        notices: {},
      },
      auth: {
        terminal: true,
      },
      elicitation: {
        form: {},
        url: {},
      },
      _meta: {
        terminal_output: true,
        "terminal-auth": true,
      },
    },
    clientInfo: {
      name: "opencode-agy-acp",
      title: "OpenCode AGY ACP Plugin",
      version: clientVersion,
    },
  }
}

/**
 * Flatten an OpenCode agent's `system` / `instructions` fields into the text
 * forwarded to the ACP server's system prompt.
 *
 * @purpose Single place that decides how an agent definition becomes prompt text.
 * @rationale `instructions` is either a plain string or `{ selected, unselected }`;
 * only `selected` applies while the agent is active. `system` comes first because
 * OpenCode treats it as the agent's base prompt.
 * @param system Value of `Agent.Info.system`.
 * @param instructions Value of `Agent.Info.instructions`.
 * @returns Trimmed, concatenated prompt text; empty string when both are absent.
 */
export function composeAgentPrompt(
  system: string | undefined,
  instructions: string | { selected?: string; unselected?: string } | undefined,
): string {
  const parts: string[] = []
  if (typeof system === "string" && system.trim().length > 0) parts.push(system.trim())
  if (typeof instructions === "string") {
    if (instructions.trim().length > 0) parts.push(instructions.trim())
  } else if (instructions && typeof instructions.selected === "string" && instructions.selected.trim().length > 0) {
    parts.push(instructions.selected.trim())
  }
  return parts.join("\n\n")
}

/**
 * Split a suffixed model id into the base model id and a reasoning level.
 *
 * @purpose `agy` advertises `gemini-4-hydrogen-low` style ids but only honours
 * the base id plus a separate `thought_level` config option, so a caller that
 * passes the suffixed id silently runs on the server default.
 * @rationale Splits only when the trailing segment is a level the server
 * advertised, so ordinary dash-bearing ids like `claude-sonnet-4-6` survive.
 * @param model Raw model id from the caller or agent config.
 * @param levels Reasoning levels the server advertised (`thought_level` options).
 * @returns The base model to set, plus the thought level to apply when present.
 */
export function splitModelVariant(
  model: string | undefined,
  levels: string[],
): { model?: string; thoughtLevel?: string } {
  if (!model) return { model: undefined }
  const slash = model.lastIndexOf("/")
  const dash = model.lastIndexOf("-")
  if (dash <= slash || dash === model.length - 1) return { model }
  const tail = model.slice(dash + 1)
  if (!levels.includes(tail)) return { model }
  return { model: model.slice(0, dash), thoughtLevel: tail }
}

export function extractAgentModelDefaults(config: OpenCodeConfig, agentName: string): {
  model?: string
  variant?: string
} {
  const modelCfg = config.agents?.[agentName]?.model
  if (!modelCfg) return {}
  if (typeof modelCfg === "string") {
    const slash = modelCfg.indexOf("/")
    return { model: slash >= 0 ? modelCfg.slice(slash + 1) : modelCfg }
  }
  return {
    model: typeof modelCfg.model === "string" ? modelCfg.model : undefined,
    variant: typeof modelCfg.variant === "string" ? modelCfg.variant : undefined,
  }
}

export function computeSessionFingerprint(payload: {
  cwd: string
  agent: string
  appendPrompt: string
  mcpServers: AcpMcpServer[]
  additionalDirectories: string[]
}): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex")
}
