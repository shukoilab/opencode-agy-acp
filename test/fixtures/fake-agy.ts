#!/usr/bin/env node
/**
 * Minimal ACP agent stand-in for tests.
 *
 * @purpose Exercise `AgyAcpClient` end to end without the real `agy` binary or
 * any network access.
 * @rationale Emits exactly the traffic a real agy server produces during a
 * reasoning turn: usage, a series of thought chunks, then message chunks, and
 * finally the prompt response.
 * @invariants Strictly newline-delimited JSON-RPC; never writes anything else to stdout.
 */
import { createInterface } from "node:readline"

const THOUGHTS = ["Step one: inspect. ", "Step two: reason. ", "Step three: answer. "]
const MESSAGES = ["Final ", "answer."]

function send(payload: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\n")
}

function notify(sessionId: string, update: Record<string, unknown>): void {
  send({ method: "session/update", params: { sessionId, update } })
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
let sessionId = "fake-session"

function makeConfigOptions() {
  return [
    { id: "model", type: "select", currentValue: "fake-model", options: [{ value: "fake-model" }] },
    {
      id: "mode",
      type: "select",
      currentValue: "default",
      options: [{ value: "default" }, { value: "accept-edits" }, { value: "plan" }],
    },
    {
      id: "thought_level",
      type: "select",
      currentValue: "high",
      options: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }],
    },
  ]
}

const configState = new Map<string, any[]>()

rl.on("line", (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)

  if (msg.method === "initialize") {
    send({
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "Fake ACP Server", version: "0.0.0" },
        agentCapabilities: {
          promptCapabilities: { image: true },
          sessionCapabilities: { close: {}, additionalDirectories: {} },
          _meta: { antigravity: { systemPrompt: { append: true } } },
        },
      },
    })
    return
  }

  if (msg.method === "session/new") {
    sessionId = `fake-session-${Math.random().toString(36).slice(2, 8)}`
    const configOptions = makeConfigOptions()
    configState.set(sessionId, configOptions)
    send({
      id: msg.id,
      result: {
        sessionId,
        configOptions,
      },
    })
    return
  }

  if (msg.method === "session/set_config_option") {
    const state = configState.get(sessionId)!
    const opt = state.find((o: any) => o.id === msg.params.configId)
    if (opt) opt.currentValue = msg.params.value
    send({ id: msg.id, result: { configOptions: state } })
    return
  }

  if (msg.method === "session/prompt") {
    notify(sessionId, { sessionUpdate: "usage_update", used: 1200, size: 1_048_576 })
    for (const text of THOUGHTS) {
      notify(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text } })
    }
    for (const text of MESSAGES) {
      notify(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } })
    }
    send({
      id: msg.id,
      result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } },
    })
    return
  }

  if (msg.method === "session/close") {
    send({ id: msg.id, result: {} })
    return
  }

  send({ id: msg.id, error: { code: -32601, message: `unsupported: ${msg.method}` } })
})
