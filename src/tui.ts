import { define } from "@opencode/plugin/tui/plugin"
import type { Context } from "@opencode/plugin/tui/plugin"

/** Marker written by the server part so this TUI part ignores foreign progress. */
const SOURCE = "opencode.agy-acp"

/** Minimum gap between non-terminal toasts; terminal statuses always show. */
const COALESCE_MS = 3000

/** Statuses that end a turn and must never be coalesced away. */
const TERMINAL = new Set(["completed", "cancelled", "error", "warning"])

/** Overall statuses map onto toast variants; tool states fall through to info. */
function variantFor(status: string): "info" | "success" | "warning" | "error" {
  if (status === "error") return "error"
  if (status === "cancelled" || status === "warning") return "warning"
  if (status === "completed") return "success"
  return "info"
}

/**
 * Surface agy progress as toasts.
 *
 * @purpose Give the user visible activity during an agy turn. OpenCode's generic
 * tool renderer reads only `input`, never `metadata`, so progress metadata is
 * invisible without this part.
 * @rationale Toasts fire on status transitions only. Per-chunk toasts would spam
 * the TUI, since the server throttles to 250 ms and a turn can carry hundreds of
 * chunks.
 * @param ctx TUI plugin context.
 * @returns Cleanup that unsubscribes the event listener.
 */
export default define({
  id: "opencode.agy-acp.tui",
  setup(ctx: Context) {
    const lastStatus = new Map<string, string>()
    let lastToastAt = 0

    const unsubscribe = ctx.data.on("session.tool.progress", (event: any) => {
      const metadata = event?.data?.metadata
      if (!metadata || metadata.source !== SOURCE) return
      if (typeof metadata.title !== "string") return

      const sessionID: string = event.data.sessionID
      const status = typeof metadata.status === "string" ? metadata.status : "info"
      // Tool transitions reuse the same status strings as turn phases, so the
      // tool label is part of the key. Otherwise a finished tool would suppress
      // the real turn-completion toast.
      const key = `${status}|${typeof metadata.activeTool === "string" ? metadata.activeTool : ""}`
      if (lastStatus.get(sessionID) === key) return

      // thinking and streaming can alternate faster than a human can read, so
      // coalesce them. Terminal statuses must always reach the user.
      const now = Date.now()
      if (!TERMINAL.has(status) && now - lastToastAt < COALESCE_MS) return
      lastToastAt = now
      lastStatus.set(sessionID, key)

      const agentLabel = typeof metadata.agent === "string" && metadata.agent ? ` · ${metadata.agent}` : ""
      ctx.ui.toast.show({
        title: `agy${agentLabel}`,
        message: metadata.title,
        variant: variantFor(status),
        duration: 2500,
        sessionID,
      })
    })

    return () => {
      unsubscribe()
    }
  },
})
