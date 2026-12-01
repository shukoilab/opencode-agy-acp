import assert from "node:assert/strict"
import { test } from "node:test"
import { DEFAULT_CLIENT_VERSION, buildInitializeParams, normalizeOptions } from "../src/config.ts"

// The initialize params a real ACP client sent, captured from a live handshake.
const ZED_REFERENCE = {
  protocolVersion: 1,
  clientCapabilities: {
    fs: { readTextFile: true, writeTextFile: true },
    terminal: true,
    session: { compaction: {}, configOptions: { boolean: {} }, notices: {} },
    auth: { terminal: true },
    elicitation: { form: {}, url: {} },
    _meta: { terminal_output: true, "terminal-auth": true },
  },
  clientInfo: {
    name: "opencode-agy-acp",
    title: "OpenCode AGY ACP Plugin",
    version: DEFAULT_CLIENT_VERSION,
  },
}

test("S9: initialize params match the verified client handshake exactly", () => {
  assert.deepEqual(buildInitializeParams(DEFAULT_CLIENT_VERSION), ZED_REFERENCE)
})

test("S9: the default client version is the Zed build string", () => {
  assert.equal(DEFAULT_CLIENT_VERSION, "1.30.2+stable.398.610ea4b8de1c6e887f03563f067278002f41256e")
})

test("S9: a custom client version flows into clientInfo.version only", () => {
  const payload = buildInitializeParams("9.9.9+custom") as any
  assert.equal(payload.clientInfo.version, "9.9.9+custom")
  assert.deepEqual(payload.clientCapabilities, ZED_REFERENCE.clientCapabilities)
  assert.equal(payload.protocolVersion, 1)
})

test("S9: protocolVersion is the integer 1, never a string", () => {
  assert.strictEqual((buildInitializeParams("x") as any).protocolVersion, 1)
})

test("S9: the clientVersion option is read by normalizeOptions", () => {
  assert.equal(normalizeOptions({ clientVersion: "  2.0.0+local  " }).clientVersion, "2.0.0+local")
  assert.equal(normalizeOptions({}).clientVersion, DEFAULT_CLIENT_VERSION)
  assert.equal(normalizeOptions({ clientVersion: "   " }).clientVersion, DEFAULT_CLIENT_VERSION)
})

test("S9: read-only agents are no longer a hardcoded option list", () => {
  const opts = normalizeOptions({}) as unknown as Record<string, unknown>
  assert.equal("readOnlyAgents" in opts, false)
  assert.equal("maxPromptBytes" in opts, false)
})
