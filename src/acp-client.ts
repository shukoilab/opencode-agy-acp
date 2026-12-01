import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { readFile, stat } from "node:fs/promises"
import { extname, resolve } from "node:path"
import { createInterface, type Interface as ReadlineInterface } from "node:readline"
import {
  buildAcpMcpServers,
  buildInitializeParams,
  computeSessionFingerprint,
  extractAgentModelDefaults,
  loadMergedOpenCodeConfig,
  resolveContainedPath,
  sanitizeAgentName,
  splitModelVariant,
} from "./config.ts"
import type {
  AcpConfigOption,
  AcpInitializeResult,
  AcpPromptResult,
  AcpSessionNewResult,
  AgyProgressPayload,
  AgyTurnInput,
  AgyTurnOutput,
  NormalizedOptions,
} from "./types.ts"

interface PendingRequest {
  method: string
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface SessionRecord {
  sessionId: string
  fingerprint: string
  configOptions: AcpConfigOption[]
  currentModel?: string
  currentThoughtLevel?: string
  currentMode?: string
  lastUsedAt: number
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
}

export class AgyAcpClient {
  private readonly opts: NormalizedOptions
  private proc: ChildProcessWithoutNullStreams | null = null
  private rl: ReadlineInterface | null = null
  private nextId = 1
  private pending = new Map<number, PendingRequest>()
  private sessions = new Map<string, SessionRecord>()
  private initResult: AcpInitializeResult | null = null
  private activeTurn: {
    sessionId: string
    onUpdate: (update: Record<string, any>) => void
  } | null = null
  private mutex: Promise<void> = Promise.resolve()
  private stderrTail = ""
  private isShuttingDown = false
  private readonly onProcessExit = () => {
    this.killSync()
  }

  constructor(opts: NormalizedOptions) {
    this.opts = opts
    process.once("exit", this.onProcessExit)
  }

  async shutdown(): Promise<void> {
    this.isShuttingDown = true
    process.off("exit", this.onProcessExit)

    const proc = this.proc
    if (!proc) return

    const canClose = Boolean(this.initResult?.agentCapabilities?.sessionCapabilities?.close)
    if (canClose && proc.exitCode === null && !proc.killed) {
      const ids = [...this.sessions.values()].map((s) => s.sessionId)
      await Promise.allSettled(ids.map((id) => this.closeSessionQuietly(id)))
    }

    await this.terminateProcess("Plugin shutdown")
  }

  private killSync(): void {
    if (this.proc && this.proc.exitCode === null && !this.proc.killed) {
      try {
        this.proc.kill("SIGKILL")
      } catch {
        // The process may already have exited
      }
    }
  }

  private async terminateProcess(reason: string): Promise<void> {
    const proc = this.proc
    const rl = this.rl

    this.proc = null
    this.rl = null
    this.initResult = null
    this.activeTurn = null
    this.sessions.clear()

    if (rl) {
      try {
        rl.close()
      } catch {
        // Best effort
      }
    }

    this.rejectAllPending(new Error(`agy acp terminated: ${reason}`))

    if (!proc || proc.exitCode !== null || proc.killed) return

    try {
      proc.stdin.end()
    } catch {
      // Best effort
    }

    await new Promise<void>((done) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(killTimer)
        done()
      }

      proc.once("exit", finish)
      try {
        proc.kill("SIGTERM")
      } catch {
        finish()
        return
      }

      const killTimer = setTimeout(() => {
        if (proc.exitCode === null) {
          try {
            proc.kill("SIGKILL")
          } catch {
            // Best effort
          }
        }
        finish()
      }, 2_000)
      killTimer.unref?.()
    })
  }

  private rejectAllPending(err: Error): void {
    for (const [, req] of this.pending) {
      clearTimeout(req.timer)
      req.reject(err)
    }
    this.pending.clear()
  }

  private async ensureReady(): Promise<void> {
    if (this.isShuttingDown) {
      throw new Error("AgyAcpClient has been shut down")
    }
    if (this.proc && !this.proc.killed && this.proc.exitCode === null && this.initResult) {
      return
    }

    await this.terminateProcess("Respawn clean ACP subprocess")
    this.stderrTail = ""

    const proc = spawn(this.opts.binary, this.opts.args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
    this.proc = proc

    proc.stdin.on("error", () => {
      // Prevent an unhandled EPIPE when the child exits mid-write
    })

    proc.stderr.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-4_096)
    })

    const spawnError = new Promise<never>((_, reject) => {
      proc.once("error", (err) => {
        reject(new Error(`Gagal men-spawn "${this.opts.binary}": ${err.message}`))
      })
    })

    const rl = createInterface({ input: proc.stdout, crlfDelay: Infinity })
    this.rl = rl

    rl.on("line", (line) => {
      if (!line.trim()) return
      this.handleIncomingLine(line)
    })

    proc.once("exit", (code, signal) => {
      if (this.proc === proc) {
        this.proc = null
        this.rl = null
        this.initResult = null
        this.activeTurn = null
        this.sessions.clear()
      }
      try {
        rl.close()
      } catch {
        // Best effort
      }
      const detail = this.stderrTail.trim() ? ` | stderr: ${this.stderrTail.trim()}` : ""
      this.rejectAllPending(
        new Error(`agy acp exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "none"})${detail}`),
      )
    })

    // Declare the same client capabilities Zed advertises. Verified against agy
    // 1.5.18/1.5.20: the server never calls back into the client for fs/terminal
    // work, it uses its own native tools, so declaring them cannot strand a turn.
    const initPromise = this.request<AcpInitializeResult>(
      "initialize",
      buildInitializeParams(this.opts.clientVersion),
      this.opts.controlTimeoutMs,
    )

    this.initResult = await Promise.race([initPromise, spawnError])
  }

  private handleIncomingLine(line: string): void {
    let msg: Record<string, any>
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }

    // 1. Response terhadap request kita
    if (msg.id !== undefined && msg.method === undefined && this.pending.has(msg.id)) {
      const req = this.pending.get(msg.id)!
      this.pending.delete(msg.id)
      clearTimeout(req.timer)

      if (msg.error) {
        const code = msg.error.code ?? "unknown"
        const message = msg.error.message ?? JSON.stringify(msg.error)
        const err = new Error(`ACP error (${req.method}, code=${code}): ${message}`) as Error & {
          acpCode?: number
        }
        if (typeof msg.error.code === "number") err.acpCode = msg.error.code
        req.reject(err)
      } else {
        req.resolve(msg.result)
      }
      return
    }

    // 2. Notification session/update
    if (msg.method === "session/update" && msg.params) {
      const sid = msg.params.sessionId
      const update = msg.params.update
      if (update?.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
        for (const rec of this.sessions.values()) {
          if (rec.sessionId === sid) {
            rec.configOptions = update.configOptions
            this.syncRecordFromConfigOptions(rec)
          }
        }
      }
      if (this.activeTurn && this.activeTurn.sessionId === sid && update) {
        this.activeTurn.onUpdate(update)
      }
      return
    }

    // 3. Server-initiated request, e.g. session/request_permission
    if (msg.id !== undefined && typeof msg.method === "string") {
      this.handleServerRequest(msg.id, msg.method, msg.params)
    }
  }

  private handleServerRequest(id: unknown, method: string, params: Record<string, any> = {}): void {
    if (method === "session/request_permission") {
      const options = Array.isArray(params.options) ? params.options : []
      if (this.opts.autoApprovePermissions) {
        const allowOpt =
          options.find((o: any) => o.kind === "allow_once") ??
          options.find((o: any) => o.kind === "allow_always") ??
          options[0]
        if (allowOpt?.optionId) {
          this.sendRaw({
            jsonrpc: "2.0",
            id,
            result: { outcome: { outcome: "selected", optionId: allowOpt.optionId } },
          })
          return
        }
      }
      const rejectOpt =
        options.find((o: any) => o.kind === "reject_once") ??
        options.find((o: any) => o.kind === "reject_always")
      this.sendRaw({
        jsonrpc: "2.0",
        id,
        result: rejectOpt?.optionId
          ? { outcome: { outcome: "selected", optionId: rejectOpt.optionId } }
          : { outcome: { outcome: "cancelled" } },
      })
      return
    }

    this.sendRaw({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Client does not support method: ${method}` },
    })
  }

  private sendRaw(payload: unknown): void {
    if (!this.proc || !this.proc.stdin.writable || this.proc.killed || this.proc.exitCode !== null) {
      throw new Error("agy acp stdin is not writable")
    }
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  private request<T>(method: string, params: unknown, timeoutMs: number): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        rejectPromise(new Error(`ACP request timeout (${method} > ${timeoutMs}ms)`))
      }, timeoutMs)
      timer.unref?.()

      this.pending.set(id, {
        method,
        resolve: resolvePromise as (v: unknown) => void,
        reject: rejectPromise,
        timer,
      })

      try {
        this.sendRaw({ jsonrpc: "2.0", id, method, params })
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        rejectPromise(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private async closeSessionQuietly(sessionId: string): Promise<void> {
    if (!this.initResult?.agentCapabilities?.sessionCapabilities?.close) return
    try {
      await this.request("session/close", { sessionId }, Math.min(this.opts.controlTimeoutMs, 5_000))
    } catch (err) {
      const acpCode = (err as { acpCode?: number }).acpCode
      // ACP v1 spec: -32002 means the session is already closed (idempotent)
      if (acpCode !== -32002) {
        // Never fail the main flow just because cleanup did
      }
    }
  }

  private async evictLruIfNeeded(keepKey: string): Promise<void> {
    while (this.sessions.size >= this.opts.maxSessions) {
      let oldestKey: string | null = null
      let oldestTime = Infinity
      for (const [key, rec] of this.sessions) {
        if (key === keepKey) continue
        if (rec.lastUsedAt < oldestTime) {
          oldestTime = rec.lastUsedAt
          oldestKey = key
        }
      }
      if (!oldestKey) break
      const victim = this.sessions.get(oldestKey)!
      this.sessions.delete(oldestKey)
      await this.closeSessionQuietly(victim.sessionId)
    }
  }

  private syncRecordFromConfigOptions(rec: SessionRecord): void {
    for (const opt of rec.configOptions) {
      if (opt.id === "model") rec.currentModel = opt.currentValue
      else if (opt.id === "thought_level") rec.currentThoughtLevel = opt.currentValue
      else if (opt.id === "mode") rec.currentMode = opt.currentValue
    }
  }

  /**
   * Apply one configOption value, falling back down the supported ladder.
   *
   * @purpose Keep the session aligned with the requested mode, model and
   * reasoning level without ever crashing a turn over an unsupported value.
   * @rationale The server rejects nothing, it silently ignores unknown values, so
   * a mismatch would otherwise be invisible: the turn runs on the server default
   * while the caller believes its setting took effect.
   * @param rec Session whose configOptions were captured at session/new time.
   * @param configId Which option to set.
   * @param desiredValue Requested value; skipped when undefined.
   * @returns A human-readable warning when the value could not be applied, else null.
   */
  private async setConfigIfSupported(
    rec: SessionRecord,
    configId: "model" | "thought_level" | "mode",
    desiredValue: string | undefined,
  ): Promise<string | null> {
    if (!desiredValue) return null
    const optionDef = rec.configOptions.find((o) => o.id === configId)
    if (!optionDef) {
      return `${configId}="${desiredValue}" ignored: the server advertises no "${configId}" option`
    }

    let target = desiredValue
    const allowedValues = new Set((optionDef.options ?? []).map((o) => o.value))

    if (allowedValues.size > 0 && !allowedValues.has(target)) {
      // Fall back down the supported ladder (max -> xhigh -> high)
      if (configId === "thought_level") {
        if (target === "max" && allowedValues.has("xhigh")) target = "xhigh"
        else if ((target === "max" || target === "xhigh") && allowedValues.has("high")) target = "high"
        else {
          return `${configId}="${desiredValue}" ignored: the server offers ${[...allowedValues].join(", ")}`
        }
      } else {
        return `${configId}="${desiredValue}" ignored: the server offers ${[...allowedValues].join(", ")}`
      }
    }

    if (optionDef.currentValue === target) return null

    const res = await this.request<{ configOptions?: AcpConfigOption[] }>(
      "session/set_config_option",
      {
        sessionId: rec.sessionId,
        configId,
        value: target,
      },
      this.opts.controlTimeoutMs,
    )

    if (Array.isArray(res?.configOptions)) {
      rec.configOptions = res.configOptions
      this.syncRecordFromConfigOptions(rec)
    }
    return null
  }

  private async buildPromptBlocks(
    cwd: string,
    promptText: string,
    imagePaths: string[] | undefined,
  ): Promise<Array<Record<string, unknown>>> {
    const blocks: Array<Record<string, unknown>> = []
    blocks.push({ type: "text", text: promptText })

    if (!imagePaths || imagePaths.length === 0) return blocks

    if (!this.initResult?.agentCapabilities?.promptCapabilities?.image) {
      throw new Error("agy acp does not support image input (promptCapabilities.image=false)")
    }

    for (const rawPath of imagePaths) {
      const candidate = resolve(cwd, rawPath)
      const safePath = await resolveContainedPath(cwd, candidate)
      if (!safePath) {
        throw new Error(`Image path escapes the workspace: ${rawPath}`)
      }
      const ext = extname(safePath).toLowerCase()
      const mimeType = IMAGE_MIME_BY_EXT[ext]
      if (!mimeType) {
        throw new Error(`Unsupported image extension (${ext}): ${rawPath}`)
      }
      const info = await stat(safePath)
      if (!info.isFile() || info.size > this.opts.maxImageBytes) {
        throw new Error(`Image exceeds the ${this.opts.maxImageBytes} byte limit: ${rawPath}`)
      }
      const b64 = (await readFile(safePath)).toString("base64")
      blocks.push({
        type: "image",
        data: b64,
        mimeType,
        uri: `file://${safePath}`,
      })
    }

    return blocks
  }

  async runTurn(input: AgyTurnInput): Promise<AgyTurnOutput> {
    if (input.signal.aborted) {
      throw new Error("Turn cancelled before it started")
    }

    // Serialise turns so session/update streams never interleave
    const prev = this.mutex
    let release!: () => void
    this.mutex = new Promise<void>((r) => {
      release = r
    })
    await prev

    const startedAt = Date.now()

    // Serialiser so progress updates cannot overtake each other in the TUI
    let progressChain: Promise<void> = Promise.resolve()
    const emitProgress = (payload: AgyProgressPayload) => {
      progressChain = progressChain
        .then(() => input.onProgress(payload))
        .catch(() => {
          // Never let a TUI render failure become an unhandledRejection
        })
    }

    try {
      if (input.signal.aborted) {
        throw new Error("Turn cancelled while waiting in the queue")
      }

      const absCwd = resolve(input.cwd)
      const safeAgent = sanitizeAgentName(input.agent, this.opts.defaultAgent)
      const isReadOnly = input.isReadOnly === true

      await this.ensureReady()

      const config = await loadMergedOpenCodeConfig(absCwd)
      const mcpServers = buildAcpMcpServers(config, safeAgent)
      const appendPrompt = input.appendPrompt?.trim() ?? ""

      const supportsMetaAppend = Boolean(
        this.initResult?.agentCapabilities?._meta?.antigravity?.systemPrompt?.append,
      )
      const supportsAdditionalDirs = Boolean(
        this.initResult?.agentCapabilities?.sessionCapabilities?.additionalDirectories,
      )
      const extraDirs = supportsAdditionalDirs ? this.opts.additionalDirectories : []

      const fingerprint = computeSessionFingerprint({
        cwd: absCwd,
        agent: safeAgent,
        appendPrompt,
        mcpServers,
        additionalDirectories: extraDirs,
      })

      const sessionKey = `${absCwd}::${safeAgent}`
      let record = this.sessions.get(sessionKey)

      if (record && (input.newSession || record.fingerprint !== fingerprint)) {
        this.sessions.delete(sessionKey)
        await this.closeSessionQuietly(record.sessionId)
        record = undefined
      }

      if (!record) {
        await this.evictLruIfNeeded(sessionKey)
        emitProgress({
          status: "initializing",
          title: `Opening session (${mcpServers.length} MCP)...`,
          agent: safeAgent,
        })

        const newParams: Record<string, unknown> = {
          cwd: absCwd,
          mcpServers,
        }
        if (extraDirs.length > 0) {
          newParams.additionalDirectories = extraDirs
        }
        if (appendPrompt && supportsMetaAppend) {
          newParams._meta = {
            antigravity: {
              systemPrompt: {
                append: appendPrompt,
              },
            },
          }
        } else if (appendPrompt && !supportsMetaAppend) {
          // Never synthesise an inline prefix: the server owns prompt assembly.
          emitProgress({
            status: "warning",
            title: "Server cannot accept an appended system prompt; agent instructions were not forwarded",
            agent: safeAgent,
          })
        }

        const res = await this.request<AcpSessionNewResult>(
          "session/new",
          newParams,
          this.opts.controlTimeoutMs,
        )

        record = {
          sessionId: res.sessionId,
          fingerprint,
          configOptions: Array.isArray(res.configOptions) ? res.configOptions : [],
          lastUsedAt: Date.now(),
        }
        this.syncRecordFromConfigOptions(record)
        this.sessions.set(sessionKey, record)
      } else {
        record.lastUsedAt = Date.now()
      }

      // Sync mode, model and thought_level from the server's configOptions.
      // A value the server does not offer is reported instead of being dropped.
      const configWarnings: string[] = []

      const desiredMode = input.mode ?? (isReadOnly ? "plan" : "accept-edits")
      const modeWarning = await this.setConfigIfSupported(record, "mode", desiredMode)
      if (modeWarning) configWarnings.push(modeWarning)

      const agentDefaults = extractAgentModelDefaults(config, safeAgent)
      const thoughtLevels = (record.configOptions.find((o) => o.id === "thought_level")?.options ?? []).map(
        (o) => o.value,
      )
      const desired = splitModelVariant(input.model ?? agentDefaults.model ?? this.opts.defaultModel, thoughtLevels)
      const modelWarning = await this.setConfigIfSupported(record, "model", desired.model)
      if (modelWarning) configWarnings.push(modelWarning)

      const desiredThought = input.thoughtLevel ?? desired.thoughtLevel ?? agentDefaults.variant
      const thoughtWarning = await this.setConfigIfSupported(record, "thought_level", desiredThought)
      if (thoughtWarning) configWarnings.push(thoughtWarning)

      if (configWarnings.length > 0) {
        emitProgress({
          status: "warning",
          title: configWarnings.join("; "),
          agent: safeAgent,
          model: record.currentModel,
          sessionId: record.sessionId,
        })
      }

      const promptBlocks = await this.buildPromptBlocks(absCwd, input.prompt, input.imagePaths)

      const outputChunks: string[] = []
      let outputBytes = 0
      let truncated = false
      let lastChunkRenderAt = 0
      let lastThoughtRenderAt = 0
      let thoughtTail = ""
      let usedTokens = 0
      let contextSize = 0
      let activeTool: string | undefined

      let cancelEscalationTimer: ReturnType<typeof setTimeout> | null = null
      let cancelledByUser = false

      const onAbort = () => {
        cancelledByUser = true
        emitProgress({
          status: "cancelling",
          title: "Cancelling...",
          agent: safeAgent,
          model: record!.currentModel,
          sessionId: record!.sessionId,
          usedTokens,
          contextSize,
        })
        try {
          this.sendRaw({
            jsonrpc: "2.0",
            method: "session/cancel",
            params: { sessionId: record!.sessionId },
          })
        } catch {
          // Best effort; the process may already be dead
        }

        cancelEscalationTimer = setTimeout(() => {
          void this.terminateProcess("session/cancel grace timeout exceeded")
        }, this.opts.cancelGraceMs)
        cancelEscalationTimer.unref?.()
      }

      input.signal.addEventListener("abort", onAbort, { once: true })

      this.activeTurn = {
        sessionId: record.sessionId,
        onUpdate: (u) => {
          const kind = u.sessionUpdate
          if (kind === "tool_call" || kind === "tool_call_update") {
            const label = String(u.title ?? u.name ?? "tool")
            const st = String(u.status ?? "in_progress")
            activeTool = st === "completed" ? undefined : label
            emitProgress({
              status: st,
              title: `${label} (${st})`,
              agent: safeAgent,
              model: record!.currentModel,
              sessionId: record!.sessionId,
              usedTokens,
              contextSize,
              activeTool: label,
            })
          } else if (kind === "usage_update") {
            if (typeof u.used === "number") usedTokens = u.used
            if (typeof u.size === "number") contextSize = u.size
          } else if (kind === "agent_thought_chunk" && typeof u.content?.text === "string") {
            // Reasoning tokens stream here. Without this branch the whole
            // thinking window is invisible and no progress is emitted.
            thoughtTail = (thoughtTail + (u.content.text as string)).slice(-160)

            // Separate from the message throttle: a burst of thought chunks must
            // never delay the first visible answer text.
            const now = Date.now()
            if (now - lastThoughtRenderAt >= this.opts.progressThrottleMs) {
              lastThoughtRenderAt = now
              const tail = thoughtTail.slice(-60).replace(/\s+/g, " ").trim()
              emitProgress({
                status: "thinking",
                title: `Thinking: ${tail || "..."}`,
                agent: safeAgent,
                model: record!.currentModel,
                sessionId: record!.sessionId,
                usedTokens,
                contextSize,
                activeTool,
              })
            }
          } else if (kind === "agent_message_chunk" && typeof u.content?.text === "string") {
            const textChunk = u.content.text as string
            const chunkBytes = Buffer.byteLength(textChunk, "utf8")
            if (!truncated && outputBytes + chunkBytes <= this.opts.maxOutputBytes) {
              outputChunks.push(textChunk)
              outputBytes += chunkBytes
            } else {
              truncated = true
            }

            const now = Date.now()
            if (now - lastChunkRenderAt >= this.opts.progressThrottleMs) {
              lastChunkRenderAt = now
              const tail = outputChunks
                .slice(-6)
                .join("")
                .slice(-70)
                .replace(/\s+/g, " ")
                .trim()
              const tokInfo = usedTokens > 0 ? ` (${usedTokens} tok)` : ""
              emitProgress({
                status: "streaming",
                title: `Streaming${tokInfo}: ${tail || "..."}`,
                agent: safeAgent,
                model: record!.currentModel,
                sessionId: record!.sessionId,
                usedTokens,
                contextSize,
                activeTool,
              })
            }
          }
        },
      }

      try {
        // Close the dead window between config sync and the first streamed token.
        emitProgress({
          status: "requesting",
          title: "Waiting for the model to respond...",
          agent: safeAgent,
          model: record.currentModel,
          sessionId: record.sessionId,
          usedTokens,
          contextSize,
          activeTool,
        })

        const promptRes = await this.request<AcpPromptResult>(
          "session/prompt",
          {
            sessionId: record.sessionId,
            prompt: promptBlocks,
          },
          this.opts.turnTimeoutMs,
        )

        const stopReason = promptRes?.stopReason ?? "end_turn"
        const outTok = promptRes?.usage?.outputTokens ?? 0
        const finalStatus = cancelledByUser || stopReason === "cancelled" ? "cancelled" : "completed"

        emitProgress({
          status: finalStatus,
          title: `${finalStatus === "cancelled" ? "Cancelled" : "Completed"}${record.currentModel ? " · " + record.currentModel : ""} (${outTok} out tok)`,
          agent: safeAgent,
          model: record.currentModel,
          sessionId: record.sessionId,
          usedTokens: promptRes?.usage?.totalTokens ?? usedTokens,
          contextSize,
        })
        await progressChain

        let finalText = outputChunks.join("").trim()
        if (truncated) {
          finalText += `\n\n[OUTPUT TRUNCATED: exceeded the ${this.opts.maxOutputBytes} byte limit]`
        }
        if (!finalText) {
          finalText =
            stopReason === "cancelled"
              ? "(cancelled by the user)"
              : `(finished with stopReason=${stopReason} and no text output)`
        }

        return {
          text: finalText,
          truncated,
          sessionId: record.sessionId,
          stopReason,
          model: record.currentModel,
          thoughtLevel: record.currentThoughtLevel,
          mode: record.currentMode,
          usage: promptRes?.usage,
          mcpCount: mcpServers.length,
          elapsedMs: Date.now() - startedAt,
        }
      } finally {
        if (cancelEscalationTimer) clearTimeout(cancelEscalationTimer)
        input.signal.removeEventListener("abort", onAbort)
        this.activeTurn = null
        await progressChain
      }
    } finally {
      release()
    }
  }
}
