import assert from "node:assert/strict"
import { test } from "node:test"
import tuiPlugin from "../src/tui.ts"

/** Capture toasts emitted by a fake TUI context. */
function harness() {
  const toasts: Array<{ title?: string; message: string; variant?: string; sessionID?: string }> = []
  let handler: ((event: any) => void) | null = null

  const ctx = {
    data: {
      on(_type: string, fn: (event: any) => void) {
        handler = fn
        return () => {
          handler = null
        }
      },
    },
    ui: {
      toast: {
        show(options: any) {
          toasts.push(options)
        },
      },
    },
  }

  const returned = tuiPlugin.setup(ctx as any)
  // Production returns a sync cleanup; the type allows a promise. Resolve either.
  const resolveCleanup = async () => {
    const value = await returned
    value?.()
  }
  const cleanup = () => {
    void resolveCleanup()
  }
  const emit = (status: string, title: string, extra: Record<string, unknown> = {}) => {
    handler?.({
      data: {
        sessionID: "ses_1",
        metadata: { source: "opencode.agy-acp", status, title, ...extra },
      },
    })
  }

  return { toasts, emit, cleanup }
}

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test("S6: foreign progress events are ignored", () => {
  const h = harness()
  h.emit("completed", "other tool", { source: "someone.else" })
  assert.equal(h.toasts.length, 0)
})

test("S6: a status transition produces exactly one toast", () => {
  const h = harness()
  h.emit("requesting", "waiting")
  h.emit("completed", "done")
  assert.equal(h.toasts.length, 2)
  assert.equal(h.toasts[0].variant, "info")
  assert.equal(h.toasts[1].variant, "success")
})

test("S6: repeating the same status does not re-toast", () => {
  const h = harness()
  h.emit("completed", "done")
  h.emit("completed", "done")
  assert.equal(h.toasts.length, 1)
})

test("S6: a finished tool does not suppress the turn-completion toast", () => {
  const h = harness()
  h.emit("completed", "tool finished", { activeTool: "write_file" })
  h.emit("completed", "turn finished")
  assert.equal(h.toasts.length, 2)
})

test("S6: warning and cancelled map to the warning variant", () => {
  const h = harness()
  h.emit("warning", "capability missing")
  h.emit("cancelled", "stopped")
  assert.deepEqual(
    h.toasts.map((t) => t.variant),
    ["warning", "warning"],
  )
})

test("S6: terminal statuses always reach the user even inside the coalescing window", () => {
  const h = harness()
  h.emit("thinking", "a")
  h.emit("streaming", "b")
  h.emit("completed", "done")
  const variants = h.toasts.map((t) => t.variant)
  assert.equal(variants.at(-1), "success")
})

test("S6: non-terminal statuses are coalesced inside the window", async () => {
  const h = harness()
  h.emit("thinking", "a")
  h.emit("streaming", "b")
  assert.equal(h.toasts.length, 1)
  await tick(5)
  assert.equal(h.toasts.length, 1)
})

test("S6: cleanup unsubscribes the listener", async () => {
  const h = harness()
  h.cleanup()
  await tick(5)
  h.emit("completed", "done")
  assert.equal(h.toasts.length, 0)
})

test("S6: toasts are keyed to the originating session", () => {
  const h = harness()
  h.emit("completed", "done")
  assert.equal(h.toasts[0].sessionID, "ses_1")
})


test("S6: the toast title includes the agent when metadata carries one", () => {
  const h = harness()
  h.emit("completed", "done", { agent: "debug" })
  assert.equal(h.toasts.length, 1)
  assert.equal(h.toasts[0].title, "agy · debug")
})

test("S6: the toast title is plain agy when no agent is present", () => {
  const h = harness()
  h.emit("completed", "done")
  assert.equal(h.toasts.length, 1)
  assert.equal(h.toasts[0].title, "agy")
})
