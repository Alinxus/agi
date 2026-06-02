import type { MarrowEvent, Message, ToolResult } from "../../../protocol/types.js"
import { AgentLoop } from "../agent/loop.js"
import { cleanAssistantTextForDisplay } from "../agent/response_text.js"
import { parseQuickAction, isScreenCoachRequest } from "../interaction/quick_actions.js"
import { POINTING_INSTRUCTION, extractPointTarget } from "../interaction/pointing.js"
import { describeToolActivity } from "../interaction/tool_activity.js"
import { recordAction } from "../trust/audit.js"
import { executeTool, getToolRisk } from "../tools/index.js"
import { stripImageParts } from "../perf.js"
import type { BrainInputSource } from "./turn.js"

export interface TurnHandlerState {
  sessionId: string
  history: Message[]
  lastAssistantMessage: string
  isBusy: boolean
  model: string
  generationId: number
  currentAbortController: AbortController | null
  currentRunner: { steer(msg: string): void } | null
  lastProgressAt: number
  lastStaleNoticeAt: number
  send: (type: MarrowEvent["type"], payload: Record<string, unknown>) => void
}

export interface TurnHandlerDeps<S extends TurnHandlerState> {
  saveSession: (sessionId: string, history: Message[]) => Promise<void>
  sendPresence: (state: S, mode: "watching" | "understanding" | "working" | "blocked", detail: string, confidence: number) => void
  shouldSpeakForSource: (source?: BrainInputSource) => boolean
  speakIfEnabled: (state: S, text: string) => void
  setPerceptionBusy: (busy: boolean) => void
  recordIdleStart: () => void
}

export async function runQuickAction<S extends TurnHandlerState>(
  state: S,
  text: string,
  source: BrainInputSource | undefined,
  deps: TurnHandlerDeps<S>
): Promise<boolean> {
  const action = parseQuickAction(text)
  if (!action) return false
  state.isBusy = true
  const runId = ++state.generationId
  state.lastProgressAt = Date.now()
  state.lastStaleNoticeAt = 0
  const display = describeToolActivity(action.toolName, action.input)
  state.send("status", { text: display })
  state.send("tool_start", { name: action.toolName, input: action.input, display, quick: true })
  deps.sendPresence(state, "working", display, 0.85)
  const startedAt = Date.now()
  try {
    const result = await executeTool(action.toolName, action.input)
    const durationMs = Date.now() - startedAt
    state.send("tool_done", { name: action.toolName, result, durationMs, quick: true })
    recordAction({
      sessionId: state.sessionId,
      toolName: action.toolName,
      input: action.input,
      result,
      risk: getToolRisk(action.toolName),
    })
    const finalText = result.success
      ? action.doneText
      : `I tried, but ${result.error ?? "the action failed"}.`
    state.send("assistant_chunk", { delta: finalText })
    state.send("assistant_done", { text: finalText, quick: true })
    state.history = stripImageParts([
      ...state.history,
      { role: "user", content: text },
      { role: "assistant", content: finalText },
    ])
    state.lastAssistantMessage = finalText
    deps.saveSession(state.sessionId, state.history).catch(() => {})
    if (deps.shouldSpeakForSource(source)) deps.speakIfEnabled(state, finalText)
    deps.sendPresence(state, result.success ? "watching" : "blocked", result.success ? "ready" : "quick action failed", result.success ? 0.75 : 0.85)
  } catch (err) {
    const msg = `I tried, but ${String(err).slice(0, 180)}`
    state.send("error", { message: msg })
    deps.sendPresence(state, "blocked", "quick action failed", 0.85)
  } finally {
    if (runId === state.generationId) {
      state.isBusy = false
      deps.recordIdleStart()
    }
  }
  return true
}

export async function runScreenCoach<S extends TurnHandlerState>(
  state: S,
  text: string,
  source: BrainInputSource | undefined,
  deps: TurnHandlerDeps<S>
): Promise<boolean> {
  if (!isScreenCoachRequest(text)) return false
  if (state.isBusy) return false
  state.isBusy = true
  const runId = ++state.generationId
  const abortController = new AbortController()
  state.currentAbortController = abortController
  state.lastProgressAt = Date.now()
  state.lastStaleNoticeAt = 0
  deps.setPerceptionBusy(true)
  state.send("status", { text: "Reading the screen..." })
  deps.sendPresence(state, "understanding", "screen coach", 0.86)

  let finalText = ""
  try {
    const runner = new AgentLoop({
      model: state.model,
      history: state.history,
      sessionId: state.sessionId,
      contextMode: "screen",
      complexity: "low",
      abortSignal: abortController.signal,
      onChunk: (delta) => {
        if (runId !== state.generationId) return
        finalText += delta
        state.lastProgressAt = Date.now()
        state.send("assistant_chunk", { delta })
      },
      onToolStart: (name, input) => {
        const display = describeToolActivity(name, input)
        state.send("tool_start", { name, input, display, screenCoach: true })
        state.send("status", { text: display })
      },
      onToolDone: (name, result, durationMs, input) => {
        state.send("tool_done", { name, result, durationMs, screenCoach: true })
        recordAction({ sessionId: state.sessionId, toolName: name, input, result: result as ToolResult, risk: getToolRisk(name) })
      },
    })
    state.currentRunner = runner
    const prompt = [
      POINTING_INSTRUCTION,
      "Screen coach mode: answer like a lightweight tutor next to the user's cursor.",
      "Be brief and practical. If there is a clear target, name it and include the hidden [POINT:x,y:label] tag.",
      "Do not take over the computer unless the user explicitly asks you to click/type/do it.",
      text,
    ].join("\n\n")
    const result = await runner.run(prompt)
    if (runId !== state.generationId) return true
    const pointed = extractPointTarget(result.finalText || finalText)
    const cleanText = cleanAssistantTextForDisplay(pointed.text)
    state.history = stripImageParts(result.history)
    state.lastAssistantMessage = cleanText
    await deps.saveSession(state.sessionId, state.history)
    state.send("assistant_done", { text: cleanText, screenCoach: true })
    if (pointed.point) {
      state.send("pointer_target", {
        x: pointed.point.x,
        y: pointed.point.y,
        label: pointed.point.label ?? "",
        text: cleanText.slice(0, 180),
      })
    }
    if (deps.shouldSpeakForSource(source)) deps.speakIfEnabled(state, cleanText)
    deps.sendPresence(state, "watching", "ready", 0.75)
  } catch (err) {
    if (runId === state.generationId) {
      state.send("error", { message: String(err) })
      deps.sendPresence(state, "blocked", String(err).slice(0, 180), 0.9)
    }
  } finally {
    if (runId === state.generationId) {
      state.isBusy = false
      state.currentAbortController = null
      state.currentRunner = null
      deps.setPerceptionBusy(false)
      deps.recordIdleStart()
    }
  }
  return true
}
