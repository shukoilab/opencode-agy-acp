#!/usr/bin/env node
/**
 * Transparent ACP proxy that validates and traces the wire.
 *
 * @purpose Prove that what OpenCode sends to `agy acp` is structurally valid ACP
 * v1, without altering the conversation.
 * @rationale Wired in through the plugin's existing `AGY_BIN` / `binary` option, so
 * no plugin code changes. It is a byte passthrough: stdout is echoed verbatim and
 * the child's exit code is propagated, therefore a broken validator can never
 * break a turn unless AGY_ACP_STRICT is set.
 * @invariants Writes exactly the child's bytes to stdout, never anything else.
 * stderr is diagnosable but excluded from the protocol stream.
 */
import { spawn } from "node:child_process"
import { createWriteStream } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { redactLine, validateLine } from "./acp-validate.ts"

const realBinary = process.env.AGY_REAL_BIN ?? join(homedir(), ".local", "bin", "agy")
const strict = process.env.AGY_ACP_STRICT === "1"
const logPath = process.env.AGY_ACP_LOG

const child = spawn(realBinary, process.argv.slice(2), {
  stdio: ["pipe", "pipe", "inherit"],
  windowsHide: true,
})

child.on("error", (err) => {
  process.stderr.write(`[acp-trace] failed to spawn ${realBinary}: ${err.message}\n`)
  process.exit(1)
})

const log = logPath ? createWriteStream(logPath, { flags: "a" }) : null

let txCount = 0
let rxCount = 0
let violationSeen = false

function report(direction: "TX" | "RX", index: number, line: string): void {
  for (const problem of validateLine(line)) {
    violationSeen = true
    process.stderr.write(`[acp-trace] ${direction} ${index}: ${problem}\n`)
  }
  if (log) {
    const entry = { direction, index, line: JSON.parse(redactLine(line) || "null") }
    log.write(`${JSON.stringify(entry)}\n`)
  }
  if (strict && violationSeen) {
    process.stderr.write("[acp-trace] strict mode: stopping on the first violation\n")
    child.kill("SIGTERM")
    process.exit(1)
  }
}

// Client -> agent.
const clientLines = createInterface({ input: process.stdin, crlfDelay: Infinity })
clientLines.on("line", (line) => {
  txCount += 1
  if (line.trim().length > 0) report("TX", txCount, line)
  child.stdin.write(`${line}\n`)
})
clientLines.on("close", () => {
  try {
    child.stdin.end()
  } catch {
    // The child may already have exited.
  }
})

// Agent -> client. Forwarded byte-for-byte before any validation runs.
child.stdout.on("data", (chunk: Buffer) => {
  process.stdout.write(chunk)
})

const agentLines = createInterface({ input: child.stdout, crlfDelay: Infinity })
agentLines.on("line", (line) => {
  rxCount += 1
  if (line.trim().length > 0) report("RX", rxCount, line)
})

const forward = (signal: NodeJS.Signals) => () => {
  try {
    child.kill(signal)
  } catch {
    // The child may already have exited.
  }
}
process.on("SIGTERM", forward("SIGTERM"))
process.on("SIGINT", forward("SIGINT"))

child.on("exit", (code, signal) => {
  agentLines.close()
  log?.end()
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code ?? 0)
})
