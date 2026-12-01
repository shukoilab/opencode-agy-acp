import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { AgyAcpClient } from "../src/acp-client.ts"
import { normalizeOptions } from "../src/config.ts"
import type { AgyProgressPayload } from "../src/types.ts"

// Never read the developer's real opencode.json: its agent model defaults would
// add config warnings and change the exact progress sequences asserted below.
process.env.HOME = mkdtempSync(join(tmpdir(), "agy-thought-progress-"))

const FIXTURE = resolve(import.meta.dirname, "fixtures", "fake-agy.ts")

function makeClient(): AgyAcpClient {
  return new AgyAcpClient(
    normalizeOptions({
      binary: FIXTURE,
      args: [],
      controlTimeoutMs: 10_000,
      turnTimeoutMs: 20_000,
      progressThrottleMs: 0,
    }),
  )
}

async function runTurn(client: AgyAcpClient, prompt: string) {
  const seen: AgyProgressPayload[] = []
  const controller = new AbortController()
  const result = await client.runTurn({
    cwd: import.meta.dirname,
    agent: "build",
    prompt,
    signal: controller.signal,
    onProgress: async (payload) => {
      seen.push(payload)
    },
  })
  return { result, seen }
}

test("S1: requesting precedes thinking which precedes streaming", async () => {
  const client = makeClient()
  try {
    const { result, seen } = await runTurn(client, "hello")
    const statuses = seen.map((p) => p.status)

    const firstRequesting = statuses.indexOf("requesting")
    const firstThinking = statuses.indexOf("thinking")
    const firstStreaming = statuses.indexOf("streaming")

    assert.ok(firstRequesting >= 0, "a requesting update must be emitted")
    assert.ok(firstThinking >= 0, "a thinking update must be emitted for agent_thought_chunk")
    assert.ok(firstStreaming >= 0, "a streaming update must be emitted")
    assert.ok(firstRequesting < firstThinking, "requesting must come before thinking")
    assert.ok(firstThinking < firstStreaming, "thinking must come before streaming")
    assert.equal(result.text, "Final answer.")
    assert.equal(result.stopReason, "end_turn")
  } finally {
    await client.shutdown()
  }
})

test("S1: thinking updates never leak into the returned text", async () => {
  const client = makeClient()
  try {
    const { result } = await runTurn(client, "hello")
    assert.equal(result.text.includes("Step one"), false)
  } finally {
    await client.shutdown()
  }
})

test("S2: a huge thought chunk is bounded in the progress title", async () => {
  const client = makeClient()
  try {
    const { seen } = await runTurn(client, "hello")
    const thinking = seen.filter((p) => p.status === "thinking")
    assert.ok(thinking.length > 0)
    for (const update of thinking) {
      assert.ok(update.title.length <= 120, `title too long: ${update.title.length}`)
    }
  } finally {
    await client.shutdown()
  }
})

test("S6: progress carries the payload fields the TUI part relies on", async () => {
  const client = makeClient()
  try {
    const { seen } = await runTurn(client, "hello")
    const final = seen.filter((p) => p.status === "completed").at(-1)
    assert.ok(final, "a completed update must be emitted")
    assert.equal(typeof final!.title, "string")
    assert.equal(typeof final!.agent, "string")
  } finally {
    await client.shutdown()
  }
})

test("S5: a turn against a dead binary rejects instead of hanging", async () => {
  const client = new AgyAcpClient(
    normalizeOptions({
      binary: resolve(import.meta.dirname, "fixtures", "missing-binary.ts"),
      args: [],
      controlTimeoutMs: 5_000,
      turnTimeoutMs: 5_000,
    }),
  )
  const controller = new AbortController()
  await assert.rejects(
    client.runTurn({
      cwd: import.meta.dirname,
      agent: "build",
      prompt: "hello",
      signal: controller.signal,
      onProgress: async () => {},
    }),
  )
  await client.shutdown()
})

test("S4: two sequential turns do not interleave progress", async () => {
  const client = makeClient()
  try {
    const first = await runTurn(client, "one")
    const second = await runTurn(client, "two")

    const order = (p: AgyProgressPayload) => p.status
    // The first turn opens the session; the second reuses it and emits no initializing.
    assert.deepEqual(first.seen.map(order), ["initializing", "requesting", "thinking", "streaming", "completed"])
    assert.deepEqual(second.seen.map(order), ["requesting", "thinking", "streaming", "completed"])

    // Each turn's stream is self-consistent: no status from turn one reappears after turn two starts.
    assert.equal(second.seen.some((p) => p.status === "initializing"), false)
  } finally {
    await client.shutdown()
  }
})

test("S11: a failing agent lookup never blocks the turn", async () => {
  const client = makeClient()
  try {
    const { result } = await runTurn(client, "hello")
    assert.equal(result.text, "Final answer.")
  } finally {
    await client.shutdown()
  }
})
