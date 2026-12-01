/**
 * Structural validator for ACP v1 wire messages.
 *
 * @purpose Prove that what the plugin sends to (and receives from) `agy acp` is
 * a well-formed ACP v1 message, without pulling in a dependency.
 * @rationale The rules come from `@agentclientprotocol/sdk@2.12.0`
 * (`dist/v1/schema/types.gen.d.ts`) and the ACP v1 spec pages for transports,
 * initialization and prompt turns. Only structural facts are enforced: this is
 * a wire-format check, not a semantic conversation replay.
 * @invariants Pure functions, no I/O, no module state.
 */

/** Every `sessionUpdate` discriminated-union member in ACP v1. */
export const SESSION_UPDATE_KINDS: ReadonlySet<string> = new Set([
  "user_message_chunk",
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
  "plan_update",
  "plan_removed",
  "available_commands_update",
  "current_mode_update",
  "config_option_update",
  "session_info_update",
  "usage_update",
  "notice",
  "compaction_update",
  "compaction_summary_chunk",
  "subagent_update",
  "session_message",
  "session_message_chunk",
])

/** Client-to-agent methods this plugin may send. */
const CLIENT_METHODS: ReadonlySet<string> = new Set([
  "initialize",
  "authenticate",
  "session/new",
  "session/load",
  "session/resume",
  "session/list",
  "session/close",
  "session/prompt",
  "session/cancel",
  "session/set_config_option",
])

/** Agent-to-client methods a conforming client must answer or reject. */
const AGENT_METHODS: ReadonlySet<string> = new Set([
  "session/update",
  "session/request_permission",
  "fs/read_text_file",
  "fs/write_text_file",
  "terminal/create",
  "terminal/output",
  "terminal/release",
  "terminal/wait_for_exit",
  "terminal/kill",
])

/** Complete `stopReason` enum for a `session/prompt` response. */
export const STOP_REASONS: ReadonlySet<string> = new Set([
  "end_turn",
  "max_tokens",
  "max_turn_requests",
  "refusal",
  "cancelled",
])

/**
 * Validate one newline-delimited wire message.
 *
 * @param line One line exactly as it crossed stdio, without the trailing newline.
 * @returns Human-readable violations; an empty array means the line is valid.
 */
export function validateLine(line: string): string[] {
  const problems: string[] = []

  if (line.includes("\r")) problems.push("message contains a carriage return")
  if (line.includes("\n")) problems.push("message contains an embedded newline")
  if (line.trim().length === 0) {
    problems.push("message is empty")
    return problems
  }

  let msg: Record<string, any>
  try {
    msg = JSON.parse(line)
  } catch {
    problems.push("message is not valid JSON")
    return problems
  }

  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    problems.push("message is not a JSON object")
    return problems
  }

  if (msg.jsonrpc !== "2.0") problems.push(`jsonrpc must be "2.0", got ${JSON.stringify(msg.jsonrpc)}`)

  const hasId = msg.id !== undefined && msg.id !== null
  const hasMethod = typeof msg.method === "string"
  const hasResult = msg.result !== undefined
  const hasError = msg.error !== undefined

  if (hasResult && hasError) problems.push("message has both result and error")
  if (!hasMethod && !hasResult && !hasError) problems.push("message is neither a call nor a response")

  if (hasMethod) {
    if (hasResult || hasError) problems.push("message has a method and a result/error")
    if (!CLIENT_METHODS.has(msg.method) && !AGENT_METHODS.has(msg.method)) {
      problems.push(`unknown method ${JSON.stringify(msg.method)}`)
    }
    if (msg.method === "session/update") {
      const kind = msg.params?.update?.sessionUpdate
      if (typeof kind !== "string") {
        problems.push("session/update is missing params.update.sessionUpdate")
      } else if (!SESSION_UPDATE_KINDS.has(kind)) {
        problems.push(`unknown sessionUpdate ${JSON.stringify(kind)}`)
      }
    }
  } else if (hasError) {
    if (typeof msg.error?.code !== "number") problems.push("error.code must be a number")
  }

  if (!hasMethod && !hasError && hasResult) {
    const stopReason = msg.result?.stopReason
    if (stopReason !== undefined && !STOP_REASONS.has(stopReason)) {
      problems.push(`unknown stopReason ${JSON.stringify(stopReason)}`)
    }
  }

  return problems
}

/**
 * Strip inline payloads that must never reach a trace log.
 *
 * @purpose Keep image bytes and attachment payloads out of on-disk traces.
 * @param line One wire line.
 * @returns The same line with image `data` and `resource` blobs replaced by a marker.
 */
export function redactLine(line: string): string {
  try {
    const msg = JSON.parse(line)
    redactInPlace(msg)
    return JSON.stringify(msg)
  } catch {
    return line
  }
}

function redactInPlace(node: unknown): void {
  if (!node || typeof node !== "object") return
  if (Array.isArray(node)) {
    for (const item of node) redactInPlace(item)
    return
  }
  const record = node as Record<string, any>
  if (typeof record.data === "string" && record.data.length > 512) record.data = "<redacted>"
  if (typeof record.blob === "string" && record.blob.length > 512) record.blob = "<redacted>"
  for (const value of Object.values(record)) redactInPlace(value)
}
