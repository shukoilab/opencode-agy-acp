import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { AgyAcpClient } from "../src/acp-client.ts"
import { normalizeOptions } from "../src/config.ts"
import type { AgyProgressPayload } from "../src/types.ts"

// The client merges the user's real opencode.json, which would inject unrelated
// agent model defaults into these assertions. Point HOME at an empty directory.
process.env.HOME = mkdtempSync(join(tmpdir(), "agy-config-warning-"))

const FIXTURE = resolve(import.meta.dirname, "fixtures", "fake-agy.ts")

function makeClient(extra: Record<string, unknown> = {}): AgyAcpClient {
  return new AgyAcpClient(
    normalizeOptions({
      binary: FIXTURE,
      args: [],
      controlTimeoutMs: 10_000,
      turnTimeoutMs: 20_000,
      progressThrottleMs: 0,
      ...extra,
    }),
  )
}

async function runTurn(client: AgyAcpClient, model?: string, thoughtLevel?: string) {
  const seen: AgyProgressPayload[] = []
  const result = await client.runTurn({
    cwd: import.meta.dirname,
    agent: "build",
    prompt: "hello",
    model,
    thoughtLevel,
    signal: new AbortController().signal,
    onProgress: async (payload) => {
      seen.push(payload)
    },
  })
  return { result, seen }
}

test("S12: an unsupported model value is reported, not silently dropped", async () => {
  const client = makeClient()
  try {
    const { seen } = await runTurn(client, "gemini-4-hydrogen")
    const warning = seen.find((p) => p.status === "warning")
    assert.ok(warning, "a warning progress must be emitted for an unsupported model")
    assert.match(warning!.title, /model="gemini-4-hydrogen" ignored/)
    assert.match(warning!.title, /the server offers fake-model/)
  } finally {
    await client.shutdown()
  }
})

test("S12: a supported model value emits no warning", async () => {
  const client = makeClient()
  try {
    const { seen } = await runTurn(client, "fake-model")
    assert.equal(
      seen.some((p) => p.status === "warning"),
      false,
      "a value the server offers must not warn",
    )
  } finally {
    await client.shutdown()
  }
})

test("S12: an unsupported thought_level that can fall back does not warn", async () => {
  const client = makeClient()
  try {
    // "max" is not offered, but the ladder maps it to "xhigh".
    const { seen } = await runTurn(client, undefined, "max")
    assert.equal(
      seen.some((p) => p.status === "warning"),
      false,
      "a ladder fallback is a success, not a warning",
    )
  } finally {
    await client.shutdown()
  }
})

test("S12: an unsupported thought_level with no fallback warns", async () => {
  const client = makeClient()
  try {
    const { seen } = await runTurn(client, undefined, "ludicrous")
    const warning = seen.find((p) => p.status === "warning")
    assert.ok(warning, "a level outside the ladder must warn")
    assert.match(warning!.title, /thought_level="ludicrous" ignored/)
    assert.match(warning!.title, /low, medium, high, xhigh/)
  } finally {
    await client.shutdown()
  }
})

test("S12: the warning never fails the turn", async () => {
  const client = makeClient()
  try {
    const { result, seen } = await runTurn(client, "nope")
    assert.ok(seen.some((p) => p.status === "warning"))
    assert.equal(result.text, "Final answer.")
    assert.equal(result.stopReason, "end_turn")
  } finally {
    await client.shutdown()
  }
})

test("S12: a suffixed model is split into base model and thought level", async () => {
  const client = makeClient()
  try {
    // The fixture advertises only "fake-model" plus low/medium/high/xhigh levels.
    const { result, seen } = await runTurn(client, "fake-model-xhigh")
    assert.equal(
      seen.some((p) => p.status === "warning"),
      false,
      "a suffixed id the server implies must not warn",
    )
    assert.equal(result.model, "fake-model")
    assert.equal(result.thoughtLevel, "xhigh")
  } finally {
    await client.shutdown()
  }
})

test("S12: an explicit thought_level wins over the model suffix", async () => {
  const client = makeClient()
  try {
    const { result, seen } = await runTurn(client, "fake-model-low", "high")
    assert.equal(seen.some((p) => p.status === "warning"), false)
    assert.equal(result.model, "fake-model")
    assert.equal(result.thoughtLevel, "high")
  } finally {
    await client.shutdown()
  }
})

test("S12: several bad values collapse into one warning update", async () => {
  const client = makeClient()
  try {
    const { seen } = await runTurn(client, "nope", "ludicrous")
    const warnings = seen.filter((p) => p.status === "warning")
    assert.equal(warnings.length, 1, "one combined warning, not one per option")
    assert.match(warnings[0].title, /model=/)
    assert.match(warnings[0].title, /thought_level=/)
  } finally {
    await client.shutdown()
  }
})
