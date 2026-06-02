// Task Execution Engine — for complex multi-step operations that require
// investigation, planning, adaptive execution, and verification.
// This is what separates "chatbot with tools" from an actual agent.
//
// Execution model:
//   RECON  → understand environment before touching anything
//   PLAN   → state a concrete step list based on what was found
//   EXECUTE → work through steps, verify each major one
//   VERIFY  → confirm the task actually succeeded end-to-end

import { getProvider } from "../providers/index.js"
import { executeTool, getActionStateContext, requireToolApprovals, selectToolDefinitionsForTask } from "../tools/index.js"
import { formatToolObservation, summarizeToolEvidence, type ToolEvidence } from "../tools/evidence.js"
import { captureRawScreen, clearScreenCache } from "../tools/screen.js"
import { formatContextForPrompt, getActiveApp } from "../context/buffer.js"
import { getMomentStateContext } from "../context/moment_state.js"
import { getSceneModelContext } from "../context/scene_model.js"
import { getWorkingContextPrompt } from "../context/working_context.js"
import { getFactsContext } from "../memory/facts.js"
import { getPreferenceContext } from "../memory/preferences.js"
import { getProfileContext } from "../memory/profiles.js"
import { getPersonalMemoryContext } from "../memory/cognition.js"
import { getReasoningPromptContext } from "../reasoning/kernel.js"
import { getWorldContext } from "../tools/index.js"
import { checkTool } from "../trust/critic.js"
import { buildSystemPrompt } from "./prompts.js"
import { setSkillContext } from "./skills.js"
import { needsCompression, compressHistory } from "./compressor.js"
import { config } from "../config.js"
import { approxBytes, perfLog, promptBytes, stripImageParts } from "../perf.js"
import type { Message, ChatOptions } from "../../../protocol/types.js"
import { shouldUseScreenContext, type AgentResult, type AgentLoopOptions } from "./loop.js"

// ── Constants ────────────────────────────────────────────────────────────────

const MAX_STEPS = Math.max(1, Number(process.env.MARROW_EXECUTOR_MAX_STEPS ?? 200))
const MAX_CONSECUTIVE_ERRORS = 3
const SERIAL_TOOLS = new Set(["browser_use", "computer_use", "run_shell"])
const TOOL_RESULT_MAX = 10_000

// ── Execution system prompt — fundamentally different mindset ─────────────────

const EXECUTION_PROMPT = `You are Marrow executing a task. You are NOT having a conversation — you are COMPLETING a task end to end.

Your execution model:

## STEP 1 — INVESTIGATE FIRST
Before touching anything, understand the environment:
- Read relevant files (package.json, Dockerfile, configs, source code)
- Run diagnostic commands to check what's installed, what's running, what the state is
- Take a screenshot if you're working with a GUI application
- Check for existing infrastructure, credentials, configurations
- State what you found: "I can see X, Y is installed, Z is configured as..."

## STEP 2 — STATE YOUR PLAN
After investigating, explicitly state what you're going to do:
"Here's my plan: 1) ... 2) ... 3) ..."
This is not optional. Always state the plan before executing.

## STEP 3 — EXECUTE STEP BY STEP
Work through your plan:
- Execute one meaningful step at a time
- After each step, check if it worked before moving on
- If a command returns an error, READ the error before retrying
- Do NOT retry the exact same command if it failed — diagnose and adapt

## STEP 4 — ADAPT WHEN THINGS GO WRONG
When something fails:
- Read the full error message
- Identify the ROOT CAUSE (not just the symptom)
- Try a DIFFERENT approach, not the same thing again
- If a prerequisite is missing, install or configure it
- If credentials are wrong, check how to get the right ones
- If the code has a bug, fix the bug

## STEP 5 — VERIFY COMPLETION
After completing the main work:
- Confirm the task actually succeeded (run a test, check the URL, read the output)
- Don't say "done" until you've verified it
- If verification fails, go back and fix it

## RULES
- Never stop because one step failed. Diagnose and continue.
- Never say "I've done X" without actually doing it with a tool call.
- If you're blocked after 3 different approaches, tell the user specifically what's blocking you and what you tried.
- Keep the user informed of major milestones, not every minor step.
- When working with GUI apps (DaVinci Resolve, Photoshop, VS Code), take screenshots to verify state before and after.`

const EXECUTION_SPINE_PROMPT = `
## MARROW SPINE EXECUTION OVERRIDE
Use the injected [Reasoning kernel], [WorkingContext], [MomentState], [SceneModel], [Managed memory beliefs], and [Shared action state] before improvising.

You are not limited to direct integrations. Compose available tools:
- Use the control ladder: verified native tools first (app_launch_verified/app_focus_by_name_verified/window_focus_verified), structured tools second, click_element/type_into_element third, computer_use last for complex UI loops.
- If no API exists, use screen, keyboard, mouse, clipboard, and screenshots.
- If an app cannot be controlled directly, operate it like a careful human and verify the visible state.
- If a final external action is unsafe, do everything up to a staged artifact, script, plan, or draft.
- If one route fails, change route: inspect files, use shell, search, browser, generated scripts, or staged artifacts.
- For long-running work, use mission(action="start") or keep explicit heartbeat/progress. Do not let silent work look frozen.

Tool results include action envelopes:
- If action.verification.status is "failed", diagnose before retrying.
- If action.verification.status is "needs_verification", run the verification strategy before claiming completion.
- Use action.effects, returned paths/ids, command output, diagnostics, staged artifacts, before/after evidence, and audit state as proof.

Stage First:
- External sends, production deploys, spending, publishing, calls, legal/financial submissions, and deletion require explicit approval.
- Staging, drafting, planning, local reversible edits, and verification are valid progress.
- Stop at the approval boundary when the next step has external or irreversible consequences.

Learning:
- Store durable user preferences, project facts, routines, and recurring blockers with memory_store().
- Save or improve reusable procedures with skill_save()/skill_edit().
- If a repeated operation is better expressed as deterministic code, create a narrow dynamic tool with register_tool(), verify it with safe sample input, then reuse it.
- Prefer skills for workflows and tools for reusable operations/parsers/integrations.`

// ── Types ────────────────────────────────────────────────────────────────────

interface ToolCall { id: string; name: string; input: Record<string, unknown> }
interface ToolResult { id: string; name: string; input?: Record<string, unknown>; result: unknown; error?: string; blocked: boolean; durationMs: number }

// ── Executor ──────────────────────────────────────────────────────────────────

export class TaskExecutor {
  private opts: AgentLoopOptions
  private consecutiveErrors = 0
  private lastActiveApp = ""
  private _steerQueue: string[] = []
  private toolsUsed: string[] = []
  private toolEvidence: ToolEvidence[] = []

  constructor(opts: AgentLoopOptions) {
    this.opts = opts
  }

  // Inject a user redirect without stopping the task.
  steer(message: string): void {
    this._steerQueue.push(message)
  }

  async run(userMessage: string): Promise<AgentResult> {
    const model = config.agentModel
    const { sessionId, abortSignal } = this.opts
    let messages: Message[] = [...this.opts.history]
    this.toolsUsed = []
    this.toolEvidence = []

    setSkillContext({ message: userMessage, app: getActiveApp() })

    if (needsCompression(messages)) {
      messages = await compressHistory(messages, sessionId)
    }

    // Build rich initial context: screenshot + environment awareness + memory
    const content = await this.buildTaskContext(userMessage)
    messages.push({ role: "user", content })

    let steps = 0
    let finalText = ""
    let accumulatedText = ""
    const toolDefinitions = await selectToolDefinitionsForTask(userMessage, model)
    perfLog("agent.tools.selected", { sessionId, mode: "executor", count: toolDefinitions.length, historyMessages: messages.length })

    while (steps < MAX_STEPS) {
      if (abortSignal?.aborted) {
        return { finalText: accumulatedText || "Stopped.", steps, history: messages, toolsUsed: this.toolsUsed, toolEvidence: this.toolEvidence, aborted: true }
      }

      // Drain steer queue — user redirects injected mid-task
      while (this._steerQueue.length > 0) {
        const redirect = this._steerQueue.shift()!
        this.opts.onChunk?.(`\n[Redirecting: ${redirect}]\n`)
        messages.push({ role: "user", content: `[User redirect mid-task]: ${redirect}` })
      }

      steps++
      this.opts.onStep?.(steps, MAX_STEPS)

      // Force replanning after too many consecutive errors
      if (this.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        this.consecutiveErrors = 0
        messages.push({
          role: "user",
          content: `[System: ${MAX_CONSECUTIVE_ERRORS} consecutive failures. Stop and diagnose. What specifically is failing and why? State a completely different approach before continuing.]`,
        })
      }

      const provider = getProvider(model)
      const systemPrompt = this.buildSystemPrompt(model)
      const providerStarted = Date.now()
      perfLog("agent.provider.start", {
        sessionId,
        mode: "executor",
        step: steps,
        model,
        tools: toolDefinitions.length,
        promptBytes: promptBytes(systemPrompt, messages),
      })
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
      perfLog("agent.provider.done", {
        sessionId,
        mode: "executor",
        step: steps,
        durationMs: Date.now() - providerStarted,
        textChars: iterationText.length,
        toolCalls: toolCalls.length,
        stopReason,
      })
      messages = stripImageParts(messages)
      clearScreenCache()

      if (abortSignal?.aborted) break

      // Handle truncated response
      if ((stopReason === "max_tokens" || stopReason === "length") && toolCalls.length === 0) {
        messages.push({ role: "assistant", content: iterationText })
        messages.push({ role: "user", content: "Continue." })
        continue
      }

      if (toolCalls.length === 0) {
        finalText = accumulatedText
        messages.push({ role: "assistant", content: iterationText })
        break
      }

      messages.push({ role: "assistant", content: iterationText || "(working...)" })

      // Dedup + stuck detection
      const uniqueCalls = this.dedup(toolCalls)
      const sig = uniqueCalls.map((tc) => `${tc.name}:${stableHash(tc.input)}`).sort().join("|")

      // Critic check
      const blocked = uniqueCalls.find((tc) => !checkTool(sessionId, tc.name, tc.input).allowed)
      if (blocked) {
        const v = checkTool(sessionId, blocked.name, blocked.input)
        const msg = v.requiresExplicitConfirmation
          ? `Need confirmation: ${v.reason} — say "yes do it" to proceed.`
          : `Blocked: ${v.reason}`
        this.opts.onChunk?.(msg)
        messages.push({ role: "assistant", content: msg })
        finalText = accumulatedText + msg
        break
      }

      const confirmation = await requireToolApprovals(uniqueCalls)
      if (!confirmation.allowed) {
        this.opts.onBlocked?.(confirmation.toolName, confirmation.reason)
        this.opts.onChunk?.(confirmation.message)
        messages.push({ role: "assistant", content: confirmation.message })
        finalText = accumulatedText + confirmation.message
        break
      }

      const results = await this.executeTools(uniqueCalls, abortSignal)

      // Track consecutive errors for adaptive replanning
      const hasError = results.some((r) => r.error && !r.error.includes("Attempt"))
      if (hasError) this.consecutiveErrors++
      else this.consecutiveErrors = 0

      messages.push({ role: "user", content: this.formatResults(results) })

      // Refresh screen if app changed
      if (this.opts.contextMode !== "direct") {
        await this.maybeRefreshScreen(messages)
      }
    }

    if (steps >= MAX_STEPS && !finalText) {
      const msg = `Reached the ${MAX_STEPS}-step limit.\n${accumulatedText}`
      return { finalText: msg, steps, history: messages, toolsUsed: this.toolsUsed, toolEvidence: this.toolEvidence, hitLimit: true }
    }

    return { finalText: finalText || accumulatedText, steps, history: messages, toolsUsed: this.toolsUsed, toolEvidence: this.toolEvidence }
  }

  // ── Context ────────────────────────────────────────────────────────────────

  private async buildTaskContext(task: string): Promise<string | import("../../../protocol/types.js").MessageContentPart[]> {
    const contextMode = this.opts.contextMode ?? "screen"
    const needsScreen = contextMode !== "direct" || shouldUseScreenContext(task)
    const parts = [
      getFactsContext(),
      getPreferenceContext(),
      getProfileContext(),
      getPersonalMemoryContext({ query: task, sessionId: this.opts.sessionId }),
      getReasoningPromptContext(task),
      getActionStateContext(),
      getWorkingContextPrompt(),
      getMomentStateContext(),
      getSceneModelContext(),
      formatContextForPrompt({ detail: needsScreen ? "full" : "light" }),
      (() => { const w = getWorldContext(); return w ? `[World model]\n${w}` : "" })(),
    ].filter(Boolean)

    const context = parts.join("\n\n")
    const skillContext = this.opts.skillContext
      ? `\n\n[Loaded Marrow skill - active operating procedure]\n${this.opts.skillContext}`
      : ""
    const fullText = context
      ? `[User task - highest priority]\n${task}${skillContext}\n\n[Supporting state - use only if relevant]\n${context}`
      : `${task}${skillContext}`
    if (!needsScreen) return fullText

    const screen = await captureRawScreen()
    this.lastActiveApp = getActiveApp()

    if (!screen) return fullText
    perfLog("agent.initial_screen", {
      mode: "executor",
      width: screen.width,
      height: screen.height,
      bytes: approxBytes(screen.data),
      ocrChars: screen.ocrText?.length ?? 0,
    })
    return [
      { type: "image" as const, data: screen.data, mediaType: "image/png" as const },
      { type: "text" as const, text: fullText },
    ]
  }

  private buildSystemPrompt(model: string): string {
    const base = buildSystemPrompt(model)
    return `${base}\n\n${EXECUTION_PROMPT}\n\n${EXECUTION_SPINE_PROMPT}`
  }

  // ── Tool execution ─────────────────────────────────────────────────────────

  private async executeTools(calls: ToolCall[], abortSignal?: AbortSignal): Promise<ToolResult[]> {
    const parallel = calls.filter((tc) => !SERIAL_TOOLS.has(tc.name))
    const serial = calls.filter((tc) => SERIAL_TOOLS.has(tc.name))
    const results: ToolResult[] = []
    if (parallel.length > 0) {
      results.push(...await Promise.all(parallel.map((tc) => this.runTool(tc, abortSignal))))
    }
    for (const tc of serial) {
      if (abortSignal?.aborted) break
      results.push(await this.runTool(tc, abortSignal))
    }
    return results
  }

  private async runTool(tc: ToolCall, abortSignal?: AbortSignal): Promise<ToolResult> {
    if (abortSignal?.aborted) return { id: tc.id, name: tc.name, result: null, blocked: false, durationMs: 0 }
    this.opts.onToolStart?.(tc.name, tc.input)
    this.toolsUsed.push(tc.name)
    const start = Date.now()
    const rawInput = tc.name === "browser_use"
      ? { ...tc.input, _onProgress: (t: string) => this.opts.onChunk?.(`\n${t}`) }
      : tc.input
    try {
      const result = await executeTool(tc.name, rawInput)
      const durationMs = Date.now() - start
      this.toolEvidence.push(summarizeToolEvidence(tc.name, tc.input, result))
      this.opts.onToolDone?.(tc.name, result, durationMs, tc.input)
      return { id: tc.id, name: tc.name, input: tc.input, result, blocked: false, durationMs }
    } catch (err) {
      return { id: tc.id, name: tc.name, result: null, blocked: false, durationMs: Date.now() - start, error: String(err) }
    }
  }

  private async maybeRefreshScreen(messages: Message[]): Promise<void> {
    const app = getActiveApp()
    if (!app || app === this.lastActiveApp) return
    this.lastActiveApp = app
    const screen = await captureRawScreen()
    if (!screen) return
    messages.push({
      role: "user",
      content: [
        { type: "image" as const, data: screen.data, mediaType: "image/png" as const },
        { type: "text" as const, text: `[App switched to: ${app}]` },
      ],
    })
  }

  // ── Formatting ─────────────────────────────────────────────────────────────

  private formatResults(results: ToolResult[]): string {
    return results.map((r) => formatToolObservation(r, TOOL_RESULT_MAX)).join("\n\n---\n\n")
  }

  private dedup(calls: ToolCall[]): ToolCall[] {
    const seen = new Set<string>()
    return calls.filter((tc) => {
      const k = `${tc.name}:${stableHash(tc.input)}`
      if (seen.has(k)) return false
      seen.add(k); return true
    })
  }

}

function stableHash(obj: unknown): string {
  try { return JSON.stringify(obj, Object.keys(obj as object).sort()) }
  catch { return String(obj) }
}
