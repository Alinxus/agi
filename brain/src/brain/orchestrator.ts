import type { MarrowEvent, Message } from "../../../protocol/types.js"
import { planBrainTurn } from "./router.js"
import type { BrainInputSource, BrainTurnPlan } from "./turn.js"
import { stripImageParts } from "../perf.js"

export interface OrchestratorState {
  sessionId: string
  history: Message[]
  lastAssistantMessage: string
  isBusy: boolean
  generationId: number
  lastProgressAt: number
  lastStaleNoticeAt: number
  pendingApproval: ((approved: boolean) => void) | null
  currentRunner: { steer(msg: string): void } | null
  send: (type: MarrowEvent["type"], payload: Record<string, unknown>) => void
}

export interface OrchestratorOptions {
  source?: BrainInputSource
  conversationFollowup?: boolean
}

export interface OrchestratorDeps<S extends OrchestratorState> {
  activeApp: () => string
  resolvePendingApproval: (state: S, text: string) => boolean
  resolveNaturalFeedback: (state: S, text: string) => boolean
  stopCurrentRun: (state: S) => void
  runQuickAction: (state: S, text: string, source?: BrainInputSource) => Promise<boolean>
  runScreenCoach: (state: S, text: string, source?: BrainInputSource) => Promise<boolean>
  sendPresence: (state: S, mode: "watching" | "working", detail: string, confidence: number) => void
  shouldSpeakForSource: (source?: BrainInputSource) => boolean
  speakIfEnabled: (state: S, text: string) => void
  saveSession: (sessionId: string, history: Message[]) => Promise<void>
}

export type OrchestratorPreTaskResult =
  | { handled: true; turn: BrainTurnPlan }
  | { handled: false; turn: BrainTurnPlan; originalText: string; text: string }

export async function handlePreTaskTurn<S extends OrchestratorState>(
  state: S,
  text: string,
  options: OrchestratorOptions,
  deps: OrchestratorDeps<S>
): Promise<OrchestratorPreTaskResult> {
  const turn = planBrainTurn({
    text,
    ...(options.source ? { source: options.source } : {}),
    conversationFollowup: Boolean(options.conversationFollowup),
    history: state.history,
    lastAssistantMessage: state.lastAssistantMessage,
    activeApp: deps.activeApp(),
    isBusy: state.isBusy,
    hasCurrentRunner: Boolean(state.currentRunner),
    hasPendingApproval: Boolean(state.pendingApproval),
  })

  if (turn.route === "approval_reply") {
    deps.resolvePendingApproval(state, text)
    return { handled: true, turn }
  }
  if (turn.route === "feedback") {
    deps.resolveNaturalFeedback(state, text)
    return { handled: true, turn }
  }
  if (turn.route === "busy_stop" || turn.route === "stop_idle") {
    deps.stopCurrentRun(state)
    return { handled: true, turn }
  }
  if (turn.route === "busy_steer" && state.currentRunner) {
    state.currentRunner.steer(turn.text)
    state.lastProgressAt = Date.now()
    state.lastStaleNoticeAt = 0
    state.send("status", { text: turn.statusText })
    deps.sendPresence(state, "working", "redirect received", 0.75)
    return { handled: true, turn }
  }
  if (turn.route === "busy_wait") {
    state.send("status", { text: turn.statusText })
    return { handled: true, turn }
  }
  if (turn.route === "quick_action") {
    const handled = await deps.runQuickAction(state, turn.originalText, options.source)
    if (handled) return { handled: true, turn }
  }
  if (turn.route === "screen_coach") {
    const handled = await deps.runScreenCoach(state, turn.originalText, options.source)
    if (handled) return { handled: true, turn }
  }
  if (turn.smallTalkReply) {
    handleSmallTalk(state, turn.originalText, turn.smallTalkReply, options, deps)
    return { handled: true, turn }
  }

  return { handled: false, turn, originalText: turn.originalText, text: turn.text }
}

function handleSmallTalk<S extends OrchestratorState>(
  state: S,
  originalText: string,
  reply: string,
  options: OrchestratorOptions,
  deps: OrchestratorDeps<S>
): void {
  state.isBusy = true
  const runId = ++state.generationId
  state.lastProgressAt = Date.now()
  state.lastStaleNoticeAt = 0
  state.send("status", { text: "Ready." })
  state.send("assistant_chunk", { delta: reply })
  state.send("assistant_done", { text: reply })
  deps.sendPresence(state, "watching", "ready", 0.8)
  state.history = stripImageParts([
    ...state.history,
    { role: "user", content: originalText },
    { role: "assistant", content: reply },
  ])
  state.lastAssistantMessage = reply
  deps.saveSession(state.sessionId, state.history).catch(() => {})
  if (deps.shouldSpeakForSource(options.source)) deps.speakIfEnabled(state, reply)
  if (runId === state.generationId) state.isBusy = false
}
