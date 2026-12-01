import { Plugin } from "@opencode/plugin"
import { AgyAcpClient } from "./acp-client.ts"
import { composeAgentPrompt, isReadOnlyAgent, normalizeOptions } from "./config.ts"

interface AgyToolArgs {
  prompt?: unknown
  agent?: unknown
  model?: unknown
  thought_level?: unknown
  mode?: unknown
  image_paths?: unknown
  new_session?: unknown
}

export default Plugin.define({
  id: "opencode.agy-acp",
  async setup(ctx) {
    const options = normalizeOptions(ctx.options)
    const client = new AgyAcpClient(options)
    const workspaceDir = ctx.location.directory

    await ctx.tool.transform((editor) => {
      editor.add({
        name: options.toolName,
        description:
          "Run a coding task on the native Google Antigravity runtime (agy). " +
          "Use this tool when the task needs real file edits or multi-step work that you should delegate. " +
          "Send ONE self-contained instruction in `prompt`; agy starts with no knowledge of this conversation, so restate the goal, the working directory, the files involved, and the expected output. " +
          "The active OpenCode agent definition, its MCP servers from opencode.json, and its read-only permissions are forwarded automatically. " +
          "Call it once per task and then use the returned text as your result; do not summarise or re-run it with the same prompt.",
        input: {
          type: "object",
          additionalProperties: false,
          required: ["prompt"],
          properties: {
            prompt: {
              type: "string",
              minLength: 1,
              description:
                "The complete task in plain text. Include: what to achieve, the absolute paths or files involved, whether the task is read-only or may edit files, and the exact output format you expect back. agy does not see this conversation, so never write 'the task above', 'as discussed', or a bare title.",
            },
            agent: {
              type: "string",
              description:
                "Almost never set this. Leave it unset to forward the OpenCode agent that is currently running, which is what you want in nearly every case. Set it only when the task must be executed under a different agent's rules, using that agent's id (for example `build`, `plan`, `research`).",
            },
            model: {
              type: "string",
              description:
                "Optional model id. Accepts `<model-id>` or `<model-id>-<level>`, for example `gemini-4-hydrogen-low`. A trailing low/medium/high/xhigh suffix is split off automatically and applied as `thought_level`, so `gemini-4-hydrogen-low` means model `gemini-4-hydrogen` at level `low`. Leave unset to use the current agent's configured model.",
            },
            thought_level: {
              type: "string",
              enum: ["low", "medium", "high", "xhigh", "max"],
              description:
                "Optional reasoning depth. Precedence: this argument, then the level suffix inside `model`, then the agent's configured variant. Set it only when depth matters independently of the model; `max` degrades to xhigh/high if the server does not offer it.",
            },
            mode: {
              type: "string",
              enum: ["default", "accept-edits", "plan"],
              description:
                "Optional execution mode. `plan` = read-only investigation that writes no files; `accept-edits` = may edit files; `default` = server default. Leave unset to derive it from the agent's permissions.",
            },
            image_paths: {
              type: "array",
              items: { type: "string" },
              description:
                "Optional image paths relative to the workspace (.png, .jpg, .jpeg, .webp, .gif). They are sent as ACP image blocks; paths outside the workspace are rejected.",
            },
            new_session: {
              type: "boolean",
              description:
                "Optional: set true to discard the previous agy session and start a clean one, for example when the earlier conversation context would confuse the task. Otherwise the existing session is reused.",
            },
          },
        },
        execute: async (rawInput, context) => {
          const args = (rawInput && typeof rawInput === "object" ? rawInput : {}) as AgyToolArgs
          if (typeof args.prompt !== "string" || args.prompt.trim().length === 0) {
            throw new Error(
              "`prompt` must be a non-empty, self-contained task. agy does not see this conversation: " +
                "write the full instruction (goal, files or directories, expected output) instead of a title or reference.",
            )
          }

          const activeAgent =
            typeof args.agent === "string" && args.agent.trim().length > 0
              ? args.agent.trim()
              : typeof context.agent === "string" && context.agent.trim().length > 0
                ? context.agent.trim()
                : options.defaultAgent

          // Forward OpenCode's own agent definition instead of rebuilding a prompt.
          // agy does not read .opencode/agents, and --agent is a process flag, so the
          // per-session system prompt append is the only channel that preserves the
          // single-process/many-agent model.
          let appendPrompt = ""
          let isReadOnly = false
          try {
            const resolved = await ctx.agent.get({
              agentID: activeAgent,
              location: { directory: workspaceDir },
            })
            appendPrompt = composeAgentPrompt(resolved?.data?.system, resolved?.data?.instructions)
            isReadOnly = isReadOnlyAgent(resolved?.data?.permissions)
          } catch {
            // Unknown agent: proceed without forwarded instructions, agy still
            // applies its own AGENTS.md and .agents/agents rules.
          }

          const imagePaths = Array.isArray(args.image_paths)
            ? args.image_paths.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
            : undefined

          const result = await client.runTurn({
            cwd: workspaceDir,
            agent: activeAgent,
            prompt: args.prompt,
            model: typeof args.model === "string" ? args.model.trim() : undefined,
            thoughtLevel: typeof args.thought_level === "string" ? args.thought_level : undefined,
            mode: typeof args.mode === "string" ? args.mode : undefined,
            imagePaths,
            newSession: args.new_session === true,
            appendPrompt,
            isReadOnly,
            signal: context.signal,
            onProgress: async (payload) => {
              await context.progress({
                source: "opencode.agy-acp",
                status: payload.status,
                title: payload.title,
                agent: payload.agent,
                ...(payload.model ? { model: payload.model } : {}),
                ...(payload.sessionId ? { sessionId: payload.sessionId } : {}),
                ...(payload.usedTokens !== undefined ? { usedTokens: payload.usedTokens } : {}),
                ...(payload.contextSize !== undefined ? { contextSize: payload.contextSize } : {}),
                ...(payload.activeTool ? { activeTool: payload.activeTool } : {}),
              })
            },
          })

          return {
            content: result.text,
            metadata: {
              status: result.stopReason === "cancelled" ? "cancelled" : "completed",
              title: `agy/${activeAgent} (${result.stopReason}, ${result.elapsedMs}ms)`,
              agent: activeAgent,
              sessionId: result.sessionId,
              model: result.model,
              thoughtLevel: result.thoughtLevel,
              mode: result.mode,
              mcpCount: result.mcpCount,
              truncated: result.truncated,
              elapsedMs: result.elapsedMs,
              ...(result.usage ? { usage: result.usage } : {}),
            },
          }
        },
      })
    })

    // OpenCode v2 cleanup: closes every ACP session and stops the child process.
    return async () => {
      await client.shutdown()
    }
  },
})
