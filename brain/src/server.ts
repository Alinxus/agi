import { WebSocketServer } from "ws"
import { v4 as uuidv4 } from "uuid"

import { parseApprovalReply } from "./brain/router.js"
import { handlePreTaskTurn } from "./brain/orchestrator.js"
import { runQuickAction as runBrainQuickAction, runScreenCoach as runBrainScreenCoach } from "./brain/turn_handlers.js"
import { runPlannedTurn } from "./brain/turn_runtime.js"
import { hasUsableProviderForModel, hostedModelUnavailableMessage, refreshMarrowCloudAccess } from "./providers/index.js"
import { getActiveApp } from "./context/buffer.js"
import { startReactor } from "./context/reactor.js"
import { saveSession } from "./session/store.js"

import { cancelSpeech, shouldSpeakForSource, speakIfEnabled, speakProactiveIfEnabled } from "./voice/output.js"
import { startPerceptionLoop, setPerceptionBusy } from "./agent/perception.js"
import { getScreenCacheStats } from "./tools/screen.js"

import { config } from "./config.js"
import { startTemporalUpdateLoop } from "./brain/temporal_patterns.js"

import { startProactivitySchedule } from "./startup/proactivity_schedule.js"
import { deliverPerceptionObservation, handleProactiveReaction } from "./proactivity/controller.js"
import { recordIdleStart } from "./agent/curator.js"
import { startCronScheduler } from "./cron/scheduler.js"

import { behavior } from "./brain/behavior.js"
import { recordResponse } from "./context/interrupt_calibrator.js"
import { updateLatestOutcomeFeedback } from "./spine/db.js"
import { formatPresence, presenceForWork, presenceFromPerception } from "./interaction/presence.js"
import { classifyNaturalFeedback } from "./interaction/feedback.js"
import { getPerceptionState } from "./context/perception_state.js"
import { recoverInterruptedMissions } from "./tasks/missions.js"
import { recoverInterruptedAgentTasks } from "./tasks/agents.js"
import { recoverInterruptedOperatorRuns } from "./tasks/operator.js"
import { messagesBytes, perfLog, stripImageParts } from "./perf.js"
import { configureShellBridges } from "./transport/bridges.js"
import { attachSession } from "./transport/session_lifecycle.js"
import type { TransportSessionState } from "./transport/session_controller.js"

startTemporalUpdateLoop()
startCronScheduler()
recoverInterruptedMissions()
recoverInterruptedAgentTasks()
recoverInterruptedOperatorRuns()
configureShellBridges({
  getActiveShellSession,
  newId: uuidv4,
  sendPresence,
  speakProactiveIfEnabled,
})

// Log startup config so the user can see what's enabled
console.log(`[config] model=${config.defaultModel} voice=${config.voiceEnabled} voiceEngine=${config.voiceEngine} deepgram=${!!config.deepgramApiKey || (config.deepgramUseCloud && !!config.marrowCloudToken)} openai=${!!config.openaiApiKey}`)

const wss = new WebSocketServer({ port: config.port })
console.log(`Marrow brain online â†' ws://localhost:${config.port}`)

type SessionState = TransportSessionState
const activeSessions = new Map<string, SessionState>()
const RECENT_SURFACE_TTL_MS = 10 * 60_000
const recentSurfaceKeys = new Map<string, number>()
const proactiveAutoExecEnabled = process.env.MARROW_PROACTIVE_AUTOEXEC === "1"

type UserMessageSource = "typed" | "voice" | "proactive" | "passive_audio"

interface HandleUserMessageOptions {
  source?: UserMessageSource
  conversationFollowup?: boolean
}

function resolvePendingApprovalFromText(state: SessionState, text: string): boolean {
  if (!state.pendingApproval) return false
  const approved = parseApprovalReply(text)
  if (approved === null) return false
  state.pendingApproval(approved)
  state.pendingApproval = null
  state.lastProgressAt = Date.now()
  state.send("status", { text: approved ? "Approved." : "Cancelled." })
  sendPresence(state, approved ? "working" : "watching", approved ? "approval received" : "approval declined", approved ? 0.85 : 0.8)
  return true
}

function resolveNaturalFeedback(state: SessionState, text: string): boolean {
  const feedback = classifyNaturalFeedback(text)
  if (!feedback) return false
  const updated = updateLatestOutcomeFeedback({
    reaction: feedback.reaction,
    usefulnessScore: feedback.usefulnessScore,
  })
  recordResponse("_any", feedback.usefulnessScore).catch(() => {})
  if (!feedback.consume) return false
  const reply = updated ? feedback.reply : "Got it. I’ll keep that feedback in mind."
  state.isBusy = true
  const runId = ++state.generationId
  state.lastProgressAt = Date.now()
  state.send("status", { text: "Feedback recorded." })
  state.send("assistant_chunk", { delta: reply })
  state.send("assistant_done", { text: reply, feedback: true })
  state.history = stripImageParts([
    ...state.history,
    { role: "user", content: text },
    { role: "assistant", content: reply },
  ])
  state.lastAssistantMessage = reply
  saveSession(state.sessionId, state.history).catch(() => {})
  sendPresence(state, "learning", "feedback recorded", 0.82)
  if (runId === state.generationId) state.isBusy = false
  return true
}

function stopCurrentRun(state: SessionState, reason = "Stopped."): void {
  state.generationId++
  cancelSpeech(state)
  if (state.currentAbortController && !state.currentAbortController.signal.aborted) {
    state.currentAbortController.abort()
  }
  state.currentAbortController = null
  state.currentRunner = null
  state.pendingClarify = null
  state.pendingApproval = null
  state.isBusy = false
  state.lastProgressAt = Date.now()
  behavior.endConversationHold()
  setPerceptionBusy(false)
  state.send("status", { text: reason })
  state.send("assistant_done", { text: reason, stopped: true })
  sendPresence(state, "watching", "stopped", 0.8)
}

function sendPresence(state: SessionState, mode: Parameters<typeof presenceForWork>[0], detail = "", confidence = 0.8): void {
  state.send("presence_update", formatPresence(presenceForWork(mode, detail, confidence)))
  state.lastPresenceSent = Date.now()
}

function sendPerceptionPresence(state: SessionState): void {
  const now = Date.now()
  if (now - state.lastPresenceSent < 1500) return
  const update = presenceFromPerception(getPerceptionState())
  state.send("presence_update", formatPresence(update))
  state.lastPresenceSent = now
}

setInterval(() => {
  const now = Date.now()
  for (const state of activeSessions.values()) {
    if (state.realtimeSTT && !state.pushToTalkActive && now > state.pushToTalkUntil && now - state.lastActivity > 60_000) {
      state.realtimeSTT.close()
      state.realtimeSTT = null
      perfLog("stt.closed_idle", { sessionId: state.sessionId })
    }
    if (!state.isBusy || state.ws.readyState !== state.ws.OPEN) continue
    const idleMs = now - state.lastProgressAt
    if (idleMs > 120_000 && now - state.lastStaleNoticeAt > 30_000) {
      state.send("status", { text: "This is taking too long. I may be blocked; press stop or send a redirect." })
      sendPresence(state, "blocked", "possibly stuck", 0.7)
      state.lastStaleNoticeAt = now
    } else if (idleMs > 35_000 && now - state.lastStaleNoticeAt > 30_000) {
      state.send("status", { text: "Still working. If this looks stuck, press stop or tell me how to redirect." })
      sendPresence(state, "working", "still working", 0.55)
      state.lastStaleNoticeAt = now
    }
  }
}, 8_000).unref()

setInterval(() => {
  const mem = process.memoryUsage()
  const sessions = [...activeSessions.values()]
  perfLog("brain.memory", {
    rss: mem.rss,
    heapUsed: mem.heapUsed,
    heapTotal: mem.heapTotal,
    external: mem.external,
    arrayBuffers: mem.arrayBuffers,
    sessions: sessions.length,
    pendingScreenshots: sessions.reduce((sum, s) => sum + s.pendingScreenshots.size, 0),
    historyBytes: sessions.reduce((sum, s) => sum + messagesBytes(s.history), 0),
    historyMessages: sessions.reduce((sum, s) => sum + s.history.length, 0),
    screenCache: getScreenCacheStats(),
  })
}, 30_000).unref()

// â"€â"€ Proactivity schedule (calendar + email awareness) â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

function handleReaction(reaction: import("./context/reactor.js").Reaction): void {
  handleProactiveReaction(reaction, [...activeSessions.values()], {
    autoExecuteEnabled: proactiveAutoExecEnabled,
    newId: uuidv4,
    shouldDeliverSurface,
    handleUserMessage,
    speakProactiveIfEnabled,
  })
}

// Wire reactor and proactivity schedule to the same callback
startReactor(handleReaction)
startProactivitySchedule(handleReaction)

let perceptionStartCheck: Promise<void> | null = null

function startSharedPerceptionLoop(): void {
  if (perceptionStartCheck) return
  perceptionStartCheck = startSharedPerceptionLoopAsync().finally(() => { perceptionStartCheck = null })
}

async function startSharedPerceptionLoopAsync(): Promise<void> {
  if (!config.visualPerceptionEnabled || config.lowPowerMode) {
    perfLog("perception.skipped", { lowPowerMode: config.lowPowerMode, enabled: config.visualPerceptionEnabled })
    return
  }
  await refreshMarrowCloudAccess()
  if (!hasUsableProviderForModel(config.defaultModel)) {
    console.warn(`[perception] Visual loop disabled: ${hostedModelUnavailableMessage()}`)
    perfLog("perception.skipped", { reason: "provider_unavailable", model: config.defaultModel })
    return
  }
  startPerceptionLoop((obs) => {
    deliverPerceptionObservation(obs, [...activeSessions.values()], {
      autoExecuteEnabled: proactiveAutoExecEnabled,
      newId: uuidv4,
      shouldDeliverSurface,
      handleUserMessage,
      speakProactiveIfEnabled,
    })
  })
}

wss.on("connection", (ws) => {
  attachSession(ws, {
    activeSessions,
    newId: uuidv4,
    startSharedPerceptionLoop,
    resolvePendingApprovalFromText,
    handleUserMessage,
    stopCurrentRun,
    sendPresence,
    sendPerceptionPresence,
  })
})
// â"€â"€ Tool bridges — dynamically routes to the most-active open session â"€â"€â"€â"€â"€â"€â"€â"€
// Called once at startup. Each bridge finds the best session at call time
// so it works correctly when multiple sessions exist (test clients, etc).

function getActiveShellSession(): SessionState | null {
  const sessions = [...activeSessions.values()].filter(
    (s) => s.ws.readyState === s.ws.OPEN
  )
  // Prefer sessions that have identified themselves as shells (sent context_update)
  const shells = sessions.filter((s) => s.isShell)
  const pool = shells.length > 0 ? shells : sessions
  return pool.sort((a, b) => b.lastActivity - a.lastActivity)[0] ?? null
}

// â"€â"€ Message handling â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

function normalizeSurfaceText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").replace(/[`'"]/g, "").trim().slice(0, 180)
}

function shouldDeliverSurface(topic: string, text: string, sessionId: string): boolean {
  const now = Date.now()
  for (const [key, ts] of recentSurfaceKeys) {
    if (now - ts > RECENT_SURFACE_TTL_MS) recentSurfaceKeys.delete(key)
  }
  const key = `${sessionId}:${topic}:${normalizeSurfaceText(text)}`
  const last = recentSurfaceKeys.get(key)
  if (last && now - last < RECENT_SURFACE_TTL_MS) return false
  recentSurfaceKeys.set(key, now)
  return true
}

async function handleUserMessage(state: SessionState, text: string, options: HandleUserMessageOptions = {}): Promise<void> {
  const preTask = await handlePreTaskTurn(state, text, options, {
    activeApp: getActiveApp,
    resolvePendingApproval: resolvePendingApprovalFromText,
    resolveNaturalFeedback,
    stopCurrentRun,
    runQuickAction: (s, msg, source) => runBrainQuickAction(s, msg, source, {
      saveSession,
      sendPresence,
      shouldSpeakForSource,
      speakIfEnabled,
      setPerceptionBusy,
      recordIdleStart,
    }),
    runScreenCoach: (s, msg, source) => runBrainScreenCoach(s, msg, source, {
      saveSession,
      sendPresence,
      shouldSpeakForSource,
      speakIfEnabled,
      setPerceptionBusy,
      recordIdleStart,
    }),
    sendPresence,
    shouldSpeakForSource,
    speakIfEnabled,
    saveSession,
  })
  if (preTask.handled) {
    return
  }
  const { turn } = preTask
  text = preTask.text

  await runPlannedTurn(state, turn, text, options, {
    saveSession,
    sendPresence,
    shouldSpeakForSource,
    speakIfEnabled,
    speakProactiveIfEnabled,
    setPerceptionBusy,
    recordIdleStart,
  })
}

process.on("SIGTERM", () => wss.close(() => process.exit(0)))
process.on("SIGINT", () => wss.close(() => process.exit(0)))



