import assert from "node:assert/strict"
import { test } from "node:test"
import { SESSION_UPDATE_KINDS, STOP_REASONS, redactLine, validateLine } from "../tools/acp-validate.ts"

const req = (method: string, params: unknown = {}) =>
  JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })

test("S1: accepts a well-formed initialize request", () => {
  assert.deepEqual(validateLine(req("initialize", { protocolVersion: 1, clientCapabilities: {} })), [])
})

test("S1: accepts a well-formed session/update notification for every known kind", () => {
  for (const kind of SESSION_UPDATE_KINDS) {
    const line = JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "s1", update: { sessionUpdate: kind } },
    })
    assert.deepEqual(validateLine(line), [], `kind ${kind} should be accepted`)
  }
})

test("S1: accepts a prompt response for every stopReason", () => {
  for (const stopReason of STOP_REASONS) {
    const line = JSON.stringify({ jsonrpc: "2.0", id: 7, result: { stopReason } })
    assert.deepEqual(validateLine(line), [], `stopReason ${stopReason} should be accepted`)
  }
})

test("S1: accepts a permission response and a cancel notification", () => {
  assert.deepEqual(
    validateLine(JSON.stringify({ jsonrpc: "2.0", id: 3, result: { outcome: { outcome: "selected", optionId: "a" } } })),
    [],
  )
  assert.deepEqual(
    validateLine(JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "s1" } })),
    [],
  )
})

test("S3: rejects non-JSON input", () => {
  assert.match(validateLine("not json")[0] ?? "", /not valid JSON/)
})

test("S3: rejects a message without jsonrpc 2.0", () => {
  const line = JSON.stringify({ id: 1, method: "initialize", params: {} })
  assert.ok(validateLine(line).some((p) => p.includes('jsonrpc must be "2.0"')))
})

test("S3: rejects an embedded newline", () => {
  assert.ok(validateLine('{"jsonrpc":"2.0"\n}').some((p) => p.includes("embedded newline")))
})

test("S3: rejects a message carrying both result and error", () => {
  const line = JSON.stringify({ jsonrpc: "2.0", id: 1, result: {}, error: { code: -1 } })
  assert.ok(validateLine(line).some((p) => p.includes("both result and error")))
})

test("S3: rejects an unknown sessionUpdate kind", () => {
  const line = JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "s1", update: { sessionUpdate: "agent_bogus_chunk" } },
  })
  assert.ok(validateLine(line).some((p) => p.includes("unknown sessionUpdate")))
})

test("S3: rejects session/update without update.sessionUpdate", () => {
  const line = JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1" } })
  assert.ok(validateLine(line).some((p) => p.includes("missing params.update.sessionUpdate")))
})

test("S3: rejects an unknown stopReason", () => {
  const line = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { stopReason: "exploded" } })
  assert.ok(validateLine(line).some((p) => p.includes("unknown stopReason")))
})

test("S3: rejects an unknown method", () => {
  assert.ok(validateLine(req("session/nope")).some((p) => p.includes("unknown method")))
})

test("S3: rejects an error response whose code is not a number", () => {
  const line = JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: "bad", message: "x" } })
  assert.ok(validateLine(line).some((p) => p.includes("error.code must be a number")))
})

test("S3: redactLine removes large inline payloads but keeps the shape", () => {
  const line = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "session/prompt",
    params: { prompt: [{ type: "image", data: "A".repeat(4096), mimeType: "image/png" }] },
  })
  const redacted = JSON.parse(redactLine(line))
  assert.equal(redacted.params.prompt[0].data, "<redacted>")
  assert.equal(redacted.params.prompt[0].type, "image")
  assert.deepEqual(validateLine(redactLine(line)), [])
})

test("S3: redactLine leaves short values and non-JSON input untouched", () => {
  const short = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { text: "hello" } })
  assert.equal(JSON.parse(redactLine(short)).result.text, "hello")
  assert.equal(redactLine("garbage"), "garbage")
})
