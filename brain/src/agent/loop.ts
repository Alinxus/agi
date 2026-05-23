// The agentic core — AGI edition.
// ReAct loop: parallel execution, dynamic vision, self-correction, hard safety rails.
// Reason → Act (parallel) → Observe → Reason again.
// Continuation: truncated responses are resumed automatically.

import { getProvider } from "../providers/index.js"
import { executeTool, getToolRisk, getWorldContext, getActionStateContext, selectToolDefinitionsForTask } from "../tools/index.js"
import { captureRawScreen } from "../tools/screen.js"
import { formatContextForPrompt, getActiveApp } from "../context/buffer.js"
import { getTemporalContext } from "../brain/temporal_patterns.js"
import { getAwarenessContext } from "../context/session_awareness.js"
import { getMomentStateContext } from "../context/moment_state.js"
import { getSceneModelContext } from "../context/scene_model.js"
import { getWorkingContextPrompt } from "../context/working_context.js"
import { checkTool, setLastUserMessage } from "../trust/critic.js"
import { requiresConfirmation as policyRequiresConfirmation } from "../trust/autonomy.js"
import { requestApproval } from "../tools/approval.js"
import { getPreferenceContext } from "../memory/preferences.js"
import { getProfileContext } from "../memory/profiles.js"
import { getEpisodicContext } from "../memory/episodic.js"
import { getFactsContext } from "../memory/facts.js"
import { getReasoningPromptContext } from "../reasoning/kernel.js"
import { needsCompression, compressHistory } from "./compressor.js"
import { buildSystemPrompt } from "./prompts.js"
import { setSkillContext } from "./skills.js"
import { config } from "../config.js"
import type { Message, ChatOptions, MessageContentPart } from "../../../protocol/types.js"

// ─── Constants ────────────────────────────────────────────────────────────────

const STEP_BUDGET = {
  low: Math.max(1, Number(process.env.MARROW_AGENT_STEPS_LOW ?? 25)),
  medium: Math.max(1, Number(process.env.MARROW_AGENT_STEPS_MEDIUM ?? 75)),
  high: Math.max(1, Number(process.env.MARROW_AGENT_STEPS_HIGH ?? 150)),
} as const
const DEFAULT_BUDGET = STEP_BUDGET.medium
const WARN_AT_REMAINING = 5
const MAX_TOOL_RETRIES = 3
const MAX_CONTINUATIONS = 3       // max times to continue a truncated response
const TOOL_RESULT_MAX_CHARS = 8000

const SERIAL_TOOLS = new Set(["browser_use", "computer_use", "run_shell"])

// ─── Types ────────────────────────────────────────────────────────────────────

interface ToolCall { id: string; name: string; input: Record<string, unknown> }

interface ToolResult {
  id: string; name: string; result: unknown
  error?: string; blocked: boolean; blockReason?: string; durationMs: number
}

export interface AgentLoopOptions {
  model: string
  history: Message[]
  sessionId: string
  complexity?: keyof typeof STEP_BUDGET
  abortSignal?: AbortSignal
  onChunk?: (delta: string) => void
  onToolStart?: (name: string, input: Record<string, unknown>) => void
  onToolDone?: (name: string, result: unknown, durationMs: number, input: Record<string, unknown>) => void
  onStep?: (step: number, maxSteps: number) => void
  onBlocked?: (toolName: string, reason: string) => void
}

export interface AgentResult {
  finalText: string; steps: number; history: Message[]
  toolsUsed: string[]
  aborted?: boolean; hitLimit?: boolean
}

// ─── AgentLoop ────────────────────────────────────────────────────────────────

export class AgentLoop {
  private opts: AgentLoopOptions
  private maxSteps: number
  private retryCount = new Map<string, number>()
  private lastStepSignature = ""
  private lastActiveApp = ""
  private _steerQueue: string[] = []
  private toolsUsed: string[] = []

  constructor(opts: AgentLoopOptions) {
    this.opts = opts
    this.maxSteps = STEP_BUDGET[opts.complexity ?? "medium"] ?? DEFAULT_BUDGET
  }

  // Inject a redirect mid-execution — user can steer without stopping the task.
  steer(message: string): void {
    this._steerQueue.push(message)
  }

  async run(userMessage: string): Promise<AgentResult> {
    const model = config.agentModel
    const { sessionId, abortSignal } = this.opts
    let messages: Message[] = [...this.opts.history]
    this.toolsUsed = []

    // Set skill context so system prompt only surfaces relevant skills
    setSkillContext({ message: userMessage, app: getActiveApp() })
    setLastUserMessage(sessionId, userMessage)

    // Compress history if long before adding the new turn
    if (needsCompression(messages)) {
      messages = await compressHistory(messages, sessionId)
    }

    const initialContent = await this.buildUserContent(userMessage, sessionId)
    messages.push({ role: "user", content: initialContent })

    let steps = 0
    let finalText = ""
    let accumulatedText = ""
    const toolDefinitions = await selectToolDefinitionsForTask(userMessage, model)

    while (steps < this.maxSteps) {
      if (abortSignal?.aborted) {
        return { finalText: accumulatedText || "Stopped.", steps, history: messages, toolsUsed: this.toolsUsed, aborted: true }
      }

      // Drain steer queue — inject user redirects before the next LLM call
      while (this._steerQueue.length > 0) {
        const redirect = this._steerQueue.shift()!
        this.opts.onChunk?.(`\n[Redirecting: ${redirect}]\n`)
        messages.push({ role: "user", content: `[User redirect]: ${redirect}` })
      }

      steps++
      this.opts.onStep?.(steps, this.maxSteps)

      if (this.maxSteps - steps === WARN_AT_REMAINING) {
        this.opts.onChunk?.(`\n[${WARN_AT_REMAINING} steps remaining]\n`)
      }

      // ── Stream response ────────────────────────────────────────────────
      const provider = getProvider(model)
      const systemPrompt = buildSystemPrompt(model)
      let iterationText = ""
      let stopReason = "end_turn"
      const toolCalls: ToolCall[] = []

      for await (const chunk of provider.chat(messages, {
        model, systemPrompt, tools: toolDefinitions, maxTokens: 8192,
      } as ChatOptions)) {
        if (abortSignal?.aborted) break
        if (chunk.type === "text") {
          iterationText += chunk.delta
          accumulatedText += chunk.delta
          this.opts.onChunk?.(chunk.delta)
        } else if (chunk.type === "tool_call") {
          toolCalls.push({ id: chunk.id, name: chunk.name, input: chunk.input })
        } else if (chunk.type === "stop") {
          stopReason = chunk.stopReason
        }
      }

      if (abortSignal?.aborted) {
        return { finalText: accumulatedText || "Stopped.", steps, history: messages, toolsUsed: this.toolsUsed, aborted: true }
      }

      // ── Handle truncated response (model hit max_tokens) ───────────────
      if ((stopReason === "max_tokens" || stopReason === "length") && toolCalls.length === 0) {
        messages.push({ role: "assistant", content: iterationText })
        let continuations = 0
        while (continuations < MAX_CONTINUATIONS && (stopReason === "max_tokens" || stopReason === "length")) {
          continuations++
          messages.push({ role: "user", content: "Continue." })
          let cont = ""
          stopReason = "end_turn"
          for await (const chunk of provider.chat(messages, {
            model, systemPrompt, tools: toolDefinitions, maxTokens: 8192,
          } as ChatOptions)) {
            if (chunk.type === "text") { cont += chunk.delta; accumulatedText += chunk.delta; this.opts.onChunk?.(chunk.delta) }
            else if (chunk.type === "stop") { stopReason = chunk.stopReason }
          }
          if (cont) messages.push({ role: "assistant", content: cont })
        }
        finalText = accumulatedText
        break
      }

      // ── No tool calls → model is done ──────────────────────────────────
      if (toolCalls.length === 0) {
        finalText = accumulatedText
        messages.push({ role: "assistant", content: iterationText })
        break
      }

      messages.push({ role: "assistant", content: iterationText || "(thinking)" })

      // ── Deduplicate + stuck detection ──────────────────────────────────
      const uniqueCalls = this.deduplicateCalls(toolCalls)
      const stepSig = this.buildStepSignature(uniqueCalls)
      if (stepSig === this.lastStepSignature && stepSig !== "") {
        const msg = "I'm repeating the same actions — something is blocking progress. Here's where I'm stuck."
        this.opts.onChunk?.(msg)
        messages.push({ role: "assistant", content: msg })
        finalText = accumulatedText + msg
        break
      }
      this.lastStepSignature = stepSig

      // ── Critic check ───────────────────────────────────────────────────
      const firstBlocked = uniqueCalls.find((tc) => !checkTool(sessionId, tc.name, tc.input).allowed)
      if (firstBlocked) {
        const verdict = checkTool(sessionId, firstBlocked.name, firstBlocked.input)
        const msg = verdict.requiresExplicitConfirmation
          ? `Need your explicit confirmation before doing this. ${verdict.reason} — say "yes do it" to proceed.`
          : `Won't do that. ${verdict.reason}`
        this.opts.onBlocked?.(firstBlocked.name, verdict.reason ?? "")
        this.opts.onChunk?.(msg)
        messages.push({ role: "assistant", content: msg })
        finalText = accumulatedText + msg
        break
      }

      const confirmation = await this.requirePolicyConfirmation(uniqueCalls)
      if (!confirmation.allowed) {
        this.opts.onBlocked?.(confirmation.toolName, confirmation.reason)
        this.opts.onChunk?.(confirmation.message)
        messages.push({ role: "assistant", content: confirmation.message })
        finalText = accumulatedText + confirmation.message
        break
      }

      // ── Execute tools ──────────────────────────────────────────────────
      const results = await this.executeTools(uniqueCalls, abortSignal)
      messages.push({ role: "user", content: this.formatResults(results) })

      // ── Dynamic vision ─────────────────────────────────────────────────
      await this.maybeRefreshScreen(messages)
    }

    if (steps >= this.maxSteps && !finalText) {
      const msg = `Reached the ${this.maxSteps}-step limit.\n${accumulatedText}`
      return { finalText: msg, steps, history: messages, toolsUsed: this.toolsUsed, hitLimit: true }
    }

    return { finalText: finalText || accumulatedText, steps, history: messages, toolsUsed: this.toolsUsed }
  }

  // ─── Tool execution ────────────────────────────────────────────────────────

  private async executeTools(calls: ToolCall[], abortSignal?: AbortSignal): Promise<ToolResult[]> {
    const parallel = calls.filter((tc) => !SERIAL_TOOLS.has(tc.name))
    const serial = calls.filter((tc) => SERIAL_TOOLS.has(tc.name))
    const results: ToolResult[] = []
    if (parallel.length > 0) results.push(...await Promise.all(parallel.map((tc) => this.runSingleTool(tc, abortSignal))))
    for (const tc of serial) {
      if (abortSignal?.aborted) break
      results.push(await this.runSingleTool(tc, abortSignal))
    }
    return results
  }

  private async runSingleTool(tc: ToolCall, abortSignal?: AbortSignal): Promise<ToolResult> {
    if (abortSignal?.aborted) return { id: tc.id, name: tc.name, result: null, blocked: false, durationMs: 0 }

    const retryKey = `${tc.name}:${stableHash(tc.input)}`
    const attempts = (this.retryCount.get(retryKey) ?? 0) + 1
    this.retryCount.set(retryKey, attempts)
    this.opts.onToolStart?.(tc.name, tc.input)
    this.toolsUsed.push(tc.name)
    const start = Date.now()

    const rawInput = tc.name === "browser_use"
      ? { ...tc.input, _onProgress: (text: string) => this.opts.onChunk?.(`\n${text}`) }
      : tc.input

    try {
      const result = await executeTool(tc.name, rawInput)
      const durationMs = Date.now() - start
      this.retryCount.set(retryKey, 0)
      this.opts.onToolDone?.(tc.name, result, durationMs, tc.input)
      return { id: tc.id, name: tc.name, result, blocked: false, durationMs }
    } catch (err) {
      const durationMs = Date.now() - start
      const errorMsg = err instanceof Error ? err.message : String(err)
      const hint = attempts >= MAX_TOOL_RETRIES
        ? ` [${attempts} failures — try a fundamentally different approach]`
        : ` [Attempt ${attempts}/${MAX_TOOL_RETRIES}]`
      return { id: tc.id, name: tc.name, result: null, blocked: false, durationMs, error: errorMsg + hint }
    }
  }

  // ─── Dynamic vision ────────────────────────────────────────────────────────

  private async maybeRefreshScreen(messages: Message[]): Promise<void> {
    const activeApp = getActiveApp()
    if (!activeApp || activeApp === this.lastActiveApp) return
    this.lastActiveApp = activeApp
    const screen = await captureRawScreen()
    if (!screen) return
    messages.push({
      role: "user",
      content: [
        { type: "image", data: screen.data, mediaType: "image/png" },
        { type: "text", text: `[Screen refreshed — active app: ${activeApp}]` },
      ],
    })
  }

  // ─── Context building ──────────────────────────────────────────────────────

  private async buildUserContent(message: string, sessionId: string): Promise<string | MessageContentPart[]> {
    const parts = [
      getFactsContext(),
      getPreferenceContext(),
      getProfileContext(),
      getReasoningPromptContext(message),
      getActionStateContext(),
      getWorkingContextPrompt(),
      getMomentStateContext(),
      getSceneModelContext(),
      formatContextForPrompt(),
      (() => { const a = getAwarenessContext(); return a ? `[What user is working on]\n${a}` : "" })(),
      (() => { const w = getWorldContext(); return w ? `[World model]\n${w}` : "" })(),
      getEpisodicContext(sessionId),
      (await getTemporalContext()) ?? "",
    ].filter(Boolean)

    const fullMessage = parts.length > 0 ? `${parts.join("\n\n")}\n\n${message}` : message
    const screen = await captureRawScreen()
    this.lastActiveApp = getActiveApp()

    if (!screen) return fullMessage
    return [
      { type: "image", data: screen.data, mediaType: "image/png" },
      { type: "text", text: fullMessage },
    ]
  }

  // ─── Formatting ────────────────────────────────────────────────────────────

  private formatResults(results: ToolResult[]): string {
    return results.map((r) => {
      const header = `[Tool: ${r.name} | ${r.durationMs}ms]`
      if (r.blocked) return `${header}\nBLOCKED: ${r.blockReason}`
      if (r.error) return `${header}\nERROR: ${r.error}`
      const output = JSON.stringify(r.result, null, 2)
      const truncated = output.length > TOOL_RESULT_MAX_CHARS
        ? output.slice(0, TOOL_RESULT_MAX_CHARS) + `\n...[truncated ${output.length - TOOL_RESULT_MAX_CHARS} chars]`
        : output
      return `${header}\n${truncated}`
    }).join("\n\n---\n\n")
  }

  private deduplicateCalls(calls: ToolCall[]): ToolCall[] {
    const seen = new Set<string>()
    return calls.filter((tc) => {
      const key = `${tc.name}:${stableHash(tc.input)}`
      if (seen.has(key)) return false
      seen.add(key); return true
    })
  }

  private buildStepSignature(calls: ToolCall[]): string {
    return calls.map((tc) => `${tc.name}:${stableHash(tc.input)}`).sort().join("|")
  }

  private async requirePolicyConfirmation(calls: ToolCall[]): Promise<
    | { allowed: true }
    | { allowed: false; toolName: string; reason: string; message: string }
  > {
    for (const tc of calls) {
      const risk = getToolRisk(tc.name)
      if (!policyRequiresConfirmation(tc.name, risk, tc.input)) continue

      const reason = `${tc.name} is ${risk}-risk or has an external/destructive outcome under the current autonomy policy`
      const approved = await requestApproval(
        `${tc.name}(${JSON.stringify(tc.input).slice(0, 500)})`,
        reason,
      )
      if (!approved) {
        return {
          allowed: false,
          toolName: tc.name,
          reason,
          message: `Need your approval before running ${tc.name}. ${reason}.`,
        }
      }
    }
    return { allowed: true }
  }
}

function stableHash(obj: unknown): string {
  try { return JSON.stringify(obj, Object.keys(obj as object).sort()) }
  catch { return String(obj) }
}
