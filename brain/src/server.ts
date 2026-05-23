import { WebSocketServer, type WebSocket } from "ws"
import { v4 as uuidv4 } from "uuid"
import type {
  MarrowEvent,
  AudioChunkPayload,
  ChatOptions,
  Message,
  ScreenshotResponsePayload,
  AutomationResultPayload,
  AutomationActionPayload,
} from "../../protocol/types.js"
import { AgentLoop } from "./agent/loop.js"
import { TaskExecutor } from "./agent/executor.js"
import { getProvider } from "./providers/index.js"
import { classifyIntent, planTask, buildIntentFrame } from "./agent/planner.js"
import { getTask } from "./tasks/queue.js"
import { pushSignal } from "./context/buffer.js"
import { startReactor } from "./context/reactor.js"
import { refreshAwareness } from "./context/session_awareness.js"
import { loadSession, saveSession } from "./session/store.js"
import { assessTranscriptTrust, RealtimeSTT, WhisperRealtimeSTT } from "./voice/stt.js"
import { startPerceptionLoop, setPerceptionBusy } from "./agent/perception.js"
import { synthesizeStream } from "./voice/tts.js"
import { recordAction } from "./trust/audit.js"
import { recordEpisode } from "./memory/episodic.js"
import { detectAndStoreCorrection } from "./memory/preferences.js"
import {
  setScreenshotRequester,
  setActionExecutor,
  setClipboardBridge,
  setClarifyCallback,
  setApprovalCallback,
  setMissionContext,
  setAgentToolContext,
  setOperatorToolContext,
  setTeachBroadcaster,
  setCardFlowBroadcaster,
  getToolRisk,
  worldModel,
} from "./tools/index.js"
import { config } from "./config.js"
import { startTemporalUpdateLoop } from "./brain/temporal_patterns.js"
import { shouldRunBriefing, generateBriefing } from "./startup/briefing.js"
import { startProactivitySchedule } from "./startup/proactivity_schedule.js"
import { recordIdleStart, maybeRunCurator } from "./agent/curator.js"
import { startCronScheduler } from "./cron/scheduler.js"
import { setTodoSession } from "./tools/todo.js"
import { behavior } from "./brain/behavior.js"
import { autoExtractFacts } from "./memory/auto_extract.js"
import { recordToolSequence, analyzeAndPropose, formatWorkflowProposal } from "./context/workflow_learner.js"
import { shouldSurface, recordSurface, recordResponse } from "./context/interrupt_calibrator.js"
import { maybeAutoGenerateSkill } from "./agent/skill_generator.js"
import { looksLikeCorrection, recordCorrection, maybeSelfImprove } from "./agent/self_improver.js"
import { proactiveAutoExecuteVerdict } from "./trust/autonomy.js"
import { createTaskRun, updateTaskRun, recordIntentFrame, recordOutcomeEvent, recordProactiveOpportunity } from "./spine/db.js"
import { buildTaskRuntimeDraft, completeTaskRuntime, failTaskRuntime } from "./tasks/runtime.js"
import { formatPresence, presenceForWork, presenceFromPerception } from "./interaction/presence.js"
import { getPerceptionState } from "./context/perception_state.js"
import { resolveFollowupMessage } from "./agent/followup_resolver.js"
import { recoverInterruptedMissions, startMission } from "./tasks/missions.js"
import { recoverInterruptedAgentTasks } from "./tasks/agents.js"
import { recoverInterruptedOperatorRuns } from "./tasks/operator.js"

startTemporalUpdateLoop()
startCronScheduler()
recoverInterruptedMissions()
recoverInterruptedAgentTasks()
recoverInterruptedOperatorRuns()
initBridges()

// Log startup config so the user can see what's enabled
console.log(`[config] model=${config.defaultModel} voice=${config.voiceEnabled} deepgram=${!!config.deepgramApiKey || (config.deepgramUseCloud && !!config.marrowCloudToken)} openai=${!!config.openaiApiKey}`)

const wss = new WebSocketServer({ port: config.port })
console.log(`Marrow brain online â†' ws://localhost:${config.port}`)

// â"€â"€ Pending request maps (screenshot + automation) â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

type PendingScreenshot = (payload: { data: string; width: number; height: number; ocrText?: string; gridAnnotated?: boolean }) => void
type PendingAutomation = (result: { success: boolean; error?: string }) => void
type PendingClipboardRead = (text: string) => void

// â"€â"€ Session state â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

interface SessionState {
  sessionId: string
  ws: WebSocket
  history: Message[]
  realtimeSTT: RealtimeSTT | WhisperRealtimeSTT | null
  model: string
  isBusy: boolean
  lastActivity: number
  lastAssistantMessage: string
  currentAbortController: AbortController | null
  currentRunner: { steer(msg: string): void } | null
  isShell: boolean
  pendingScreenshots: Map<string, PendingScreenshot>
  pendingAutomation: Map<string, PendingAutomation>
  pendingClipboardRead: Array<PendingClipboardRead>
  pendingClarify: ((answer: string) => void) | null
  pendingApproval: ((approved: boolean) => void) | null
  pendingCardFlows: Map<string, { topic: string; agentPrompt?: string }>
  partialTranscript: string
  pushToTalkActive: boolean
  pushToTalkUntil: number
  activeFile: string
  lastPresenceSent: number
  voiceOutputUntil: number
  lastLowConfidenceAt: number
  generationId: number
  ttsGeneration: number
  lastProgressAt: number
  lastStaleNoticeAt: number
  send: (type: MarrowEvent["type"], payload: Record<string, unknown>) => void
}

const activeSessions = new Map<string, SessionState>()
const RECENT_SURFACE_TTL_MS = 10 * 60_000
const recentSurfaceKeys = new Map<string, number>()

type UserMessageSource = "typed" | "voice" | "proactive" | "passive_audio"

interface HandleUserMessageOptions {
  source?: UserMessageSource
  conversationFollowup?: boolean
}

function isStopRequest(text: string): boolean {
  const cleaned = behavior.stripTriggerWord(text).toLowerCase().replace(/[.!?]+$/g, "").trim()
  return /^(?:stop|cancel|halt|abort|shut up|pause|enough|stop generation|stop talking|stop working|never mind|nevermind)$/.test(cleaned)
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

// â"€â"€ Proactivity schedule (calendar + email awareness) â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

function handleReaction(reaction: import("./context/reactor.js").Reaction): void {
  // Don't fire proactive observations while snoozed
  if (behavior.isSnoozed) {
    console.log(`[reactor] Snoozed — suppressed: ${reaction.topic}`)
    return
  }

  const sessions = [...activeSessions.values()].filter(s => s.ws.readyState === s.ws.OPEN)
  const target = sessions.sort((a, b) => b.lastActivity - a.lastActivity)[0]
  if (!target) return

  // Calibration gate — suppress topics with low historical response rate (fire-and-forget check)
  const activeApp = target.isShell ? "shell" : "unknown"
  shouldSurface(reaction.topic, activeApp).then((ok) => {
    if (!ok) { console.log(`[reactor] Calibrated out: ${reaction.topic}`); return }
    _deliverReaction(reaction, target)
  }).catch(() => _deliverReaction(reaction, target))
}

function _deliverReaction(reaction: import("./context/reactor.js").Reaction, target: SessionState): void {
  if (!shouldDeliverSurface(reaction.topic, reaction.text, target.sessionId)) {
    console.log(`[reactor] Suppressed duplicate [${reaction.topic}]`)
    return
  }

  console.log(`[reactor] [${reaction.topic}] ${reaction.text}`)
  recordProactiveOpportunity({
    topic: reaction.topic,
    mode: reaction.proactiveMode ?? (reaction.autoExecute ? "act_or_stage" : reaction.agentPrompt ? "surface_suggestion" : "notice_silently"),
    text: reaction.text,
    source: "reactor",
    confidence: reaction.confidence ?? (reaction.urgency === "high" ? 0.85 : reaction.urgency === "medium" ? 0.7 : 0.55),
    urgency: reaction.urgency,
    userResponse: "unknown",
  })

  if (reaction.autoExecute && reaction.agentPrompt && !target.isBusy) {
    const verdict = proactiveAutoExecuteVerdict(reaction.agentPrompt)
    if (verdict.allowed) {
      handleUserMessage(target, reaction.agentPrompt, { source: "proactive" }).catch(console.error)
      return
    }
    console.log(`[reactor] Auto-exec downgraded: ${verdict.reason}`)
    reaction = { ...reaction, autoExecute: false, requiresConfirmation: true }
  }

  // Reactions that require confirmation get a richer confirm card instead of a plain banner
  if (reaction.requiresConfirmation && reaction.agentPrompt && target.isShell) {
    const flowId = uuidv4()
    target.pendingCardFlows.set(flowId, {
      topic: reaction.topic,
      agentPrompt: reaction.agentPrompt,
    })
    target.send("card_flow_start", {
      flowId,
      topic: reaction.topic,
      anchor: "bottom-right",
      style: "tooltip",
      steps: [{
        type: "confirm",
        title: reaction.topic.replace(/_/g, " "),
        content: reaction.text,
        yesLabel: "Yes, do it",
        noLabel: "Not now",
      }],
    })
    speakIfEnabled(target, reaction.text)
  } else {
    target.send("proactive_surface", {
      text: reaction.text,
      requiresConfirmation: reaction.requiresConfirmation,
      topic: reaction.topic,
      ...(reaction.agentPrompt ? { agentPrompt: reaction.agentPrompt } : {}),
    })
    speakIfEnabled(target, reaction.text)
  }
  recordSurface(reaction.topic, target.isShell ? "shell" : "unknown").catch(() => {})
}

// Wire reactor and proactivity schedule to the same callback
startReactor(handleReaction)
startProactivitySchedule(handleReaction)

function startSharedPerceptionLoop(): void {
  startPerceptionLoop((obs) => {
    const sessions = [...activeSessions.values()].filter(
      (s) => s.ws.readyState === s.ws.OPEN && s.isShell
    )
    const target = sessions.sort((a, b) => b.lastActivity - a.lastActivity)[0]
    if (!target) return
    if (behavior.isSnoozed) return
    if (target.isBusy && !obs.requiresConfirmation && !obs.autoExecute) return
    if (!shouldDeliverSurface(obs.topic, obs.text, target.sessionId)) {
      console.log(`[perception] Suppressed duplicate [${obs.topic}]`)
      return
    }

    // Level 3: auto-execute reversible observations only; downgrade anything
    // that touches external communication, money, deletion, deployment, etc.
    if (obs.autoExecute && !target.isBusy && !behavior.isSnoozed) {
      const prompt = obs.agentPrompt ?? obs.text
      const verdict = proactiveAutoExecuteVerdict(prompt)
      if (verdict.allowed) {
        console.log(`[perception->autoexec] ${obs.text}`)
        handleUserMessage(target, prompt, { source: "proactive" }).catch(console.error)
        return
      }
      console.log(`[perception] Auto-exec downgraded: ${verdict.reason}`)
      obs = { ...obs, autoExecute: false, requiresConfirmation: true }
    }

    console.log(`[perception->shell] ${obs.text}`)
    recordProactiveOpportunity({
      topic: obs.topic,
      mode: obs.autoExecute ? "act_or_stage" : obs.agentPrompt ? "surface_suggestion" : "notice_silently",
      text: obs.text,
      source: "perception",
      confidence: 0.65,
      urgency: obs.requiresConfirmation ? "medium" : "low",
      userResponse: "unknown",
    })
    target.send("proactive_surface", {
      text: obs.text,
      requiresConfirmation: obs.requiresConfirmation,
      topic: obs.topic,
      ...(obs.agentPrompt ? { agentPrompt: obs.agentPrompt } : {}),
      ...(obs.targetX !== undefined ? { targetX: obs.targetX } : {}),
      ...(obs.targetY !== undefined ? { targetY: obs.targetY } : {}),
    })
    speakIfEnabled(target, obs.text)
  })
}

const POINTING_INSTRUCTION = [
  "[Cursor pointing available: when answering a screen or UI question and a concrete visible target would help,",
  "end the final answer with exactly one hidden coordinate tag like [POINT:123,456:short label] or [POINT:123,456:short label:screen1].",
  "Use screenshot pixel coordinates. Do not add the tag unless pointing is genuinely useful.",
  "Keep the spoken/displayed answer natural; the tag will be removed before the user sees it.]",
].join(" ")

function extractPointTarget(text: string): {
  text: string
  point?: { x: number; y: number; label?: string }
} {
  const match = text.match(/\s*\[POINT:\s*(?:(none)|(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?::([^\]\n:]+))?(?::screen\d+)?)\s*\]\s*$/i)
  if (!match || match.index === undefined) return { text }
  const cleanText = text.slice(0, match.index).trim()
  if (match[1]) return { text: cleanText }
  const x = Number(match[2])
  const y = Number(match[3])
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { text }
  const label = match[4]?.trim()
  return {
    text: cleanText,
    point: {
      x: Math.round(x),
      y: Math.round(y),
      ...(label ? { label } : {}),
    },
  }
}

// â"€â"€ Connection handler â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

wss.on("connection", (ws: WebSocket) => {
  const sessionId = uuidv4()

  const send = (type: MarrowEvent["type"], payload: Record<string, unknown>): void => {
    if (ws.readyState !== ws.OPEN) return
    ws.send(JSON.stringify({ type, payload, timestamp: Date.now(), id: uuidv4() }))
  }

  const state: SessionState = {
    sessionId, ws, history: [],
    realtimeSTT: null,
    model: config.defaultModel,
    isBusy: false,
    lastActivity: Date.now(),
    lastAssistantMessage: "",
    currentAbortController: null,
    currentRunner: null,
    isShell: false,
    pendingScreenshots: new Map(),
    pendingAutomation: new Map(),
    pendingClipboardRead: [],
    pendingClarify: null,
    pendingApproval: null,
    pendingCardFlows: new Map(),
    partialTranscript: "",
    pushToTalkActive: false,
    pushToTalkUntil: 0,
    activeFile: "",
    lastPresenceSent: 0,
    voiceOutputUntil: 0,
    lastLowConfidenceAt: 0,
    generationId: 0,
    ttsGeneration: 0,
    lastProgressAt: Date.now(),
    lastStaleNoticeAt: 0,
    send,
  }

  activeSessions.set(sessionId, state)
  setTodoSession(sessionId)
  setMissionContext(sessionId, state.model)
  setAgentToolContext(sessionId, state.model)
  setOperatorToolContext(sessionId, state.model)
  wireBridges(state)

  // STT starts lazily when the shell sends voice/audio activity. Benchmark
  // and test WebSocket clients should not open Deepgram/Whisper sessions.

  loadSession(sessionId).then(async (history) => {
    state.history = history
    send("status", { ready: true, model: state.model, sessionId })

    setTimeout(async () => {
      if (ws.readyState !== ws.OPEN || !state.isShell) return

      // Morning briefing — fires once per day on first shell connection
      if (shouldRunBriefing()) {
        const brief = await generateBriefing()
        if (brief && ws.readyState === ws.OPEN) {
          send("proactive_surface", { text: brief, requiresConfirmation: false, topic: "morning_briefing" })
          speakIfEnabled(state, brief)
        }
      }

      // First-run onboarding — only surface in the real shell, not benchmark/test clients.
      const entityCount = worldModel.toPromptContext().length
      if (entityCount < 20 && ws.readyState === ws.OPEN) {
        const onboardingText = "I'm Marrow — I live on this computer and help you get things done. What are you working on right now, and is there anything you'd like me to know about you or your work?"
        send("proactive_surface", {
          text: onboardingText,
          requiresConfirmation: false,
          topic: "onboarding",
        })
        speakIfEnabled(state, onboardingText)
      }
    }, 3000)
  })

  ws.on("message", async (raw: Buffer | string, isBinary: boolean) => {
    state.lastActivity = Date.now()

    if (isBinary && Buffer.isBuffer(raw)) {
      ensureStt(state, send)
      state.realtimeSTT?.sendAudio(raw)
      return
    }

    let event: MarrowEvent
    try {
      event = JSON.parse(raw.toString()) as MarrowEvent
    } catch {
      send("error", { message: "Invalid JSON" })
      return
    }

    switch (event.type) {
      case "context_update": {
        state.isShell = true  // only shells send context_update
        startSharedPerceptionLoop()
        const { signalType, value, source } = event.payload as Record<string, string | undefined>
        if (signalType && value) {
          pushSignal({
            type: signalType as Parameters<typeof pushSignal>[0]["type"],
            value,
            timestamp: event.timestamp,
            ...(source ? { source } : {}),
          })
          // Feed significant context signals to the world model for entity extraction
          if (signalType === "selected_text" || signalType === "window_title") {
            worldModel.extractFromContext(value).catch(() => {})
          }
          if (signalType === "active_file" && value) {
            state.activeFile = value
          }
          sendPerceptionPresence(state)
        }
        break
      }

      case "clipboard_update": {
        // Shell proactively pushes clipboard changes into context
        const text = event.payload["text"] as string
        pushSignal({ type: "clipboard", value: text, timestamp: event.timestamp })
        // Resolve any pending clipboard reads
        const resolve = state.pendingClipboardRead.shift()
        if (resolve) resolve(text)
        break
      }

      case "screenshot_response": {
        const payload = event.payload as unknown as ScreenshotResponsePayload
        const resolve = state.pendingScreenshots.get(payload.requestId)
        if (resolve) {
          state.pendingScreenshots.delete(payload.requestId)
          resolve({
            data: payload.data,
            width: payload.width,
            height: payload.height,
            ...(payload.ocrText ? { ocrText: payload.ocrText } : {}),
            ...(payload.gridAnnotated ? { gridAnnotated: true } : {}),
          })
        }
        break
      }

      case "automation_result": {
        const payload = event.payload as unknown as AutomationResultPayload
        const resolve = state.pendingAutomation.get(payload.actionId)
        if (resolve) {
          state.pendingAutomation.delete(payload.actionId)
          resolve({ success: payload.success, ...(payload.error ? { error: payload.error } : {}) })
        }
        break
      }

      case "wake_word_detected": {
        // Shell detected wake word — open overlay and start listening
        ensureStt(state, send)
        send("status", { text: "Listening..." })
        break
      }

      case "voice_input_state": {
        state.isShell = true
        ensureStt(state, send)
        const active = Boolean(event.payload["active"])
        state.pushToTalkActive = active
        state.pushToTalkUntil = Date.now() + (active ? 10 * 60_000 : 8_000)
        send("status", { text: active ? "Listening..." : "Transcribing..." })
        sendPresence(state, active ? "thinking" : "working", active ? "push-to-talk" : "transcribing", 0.75)
        break
      }

      case "audio_chunk": {
        // Stream audio to Realtime STT — it handles VAD + transcription
        ensureStt(state, send)
        const payload = event.payload as unknown as AudioChunkPayload
        const pcm = Buffer.from(payload.data, "base64")
        state.realtimeSTT?.sendAudio(pcm)
        break
      }

      case "stop_generation": {
        stopCurrentRun(state)
        break
      }

      case "steer": {
        const steerText = (event.payload["text"] as string | undefined)?.trim()
        if (steerText && state.currentRunner) {
          state.currentRunner.steer(steerText)
          state.send("status", { text: "Got it — adjusting..." })
        }
        break
      }

      case "clarify_answer": {
        const answer = (event.payload["answer"] as string | undefined) ?? ""
        if (state.pendingClarify) {
          state.pendingClarify(answer)
          state.pendingClarify = null
        }
        break
      }

      case "approval_response": {
        const approved = Boolean(event.payload["approved"])
        if (state.pendingApproval) {
          state.pendingApproval(approved)
          state.pendingApproval = null
        }
        break
      }

      case "user_message": {
        const text = (event.payload["text"] as string | undefined)?.trim()
        const agentPrompt = (event.payload["agentPrompt"] as string | undefined)?.trim()
        const evalMode = event.payload["evalMode"] as string | undefined
        if (text) {
          if (evalMode === "answer_only") {
            await handleAnswerOnlyMessage(state, text)
            break
          }
          if (isStopRequest(text) && state.isBusy) {
            stopCurrentRun(state)
            break
          }
          worldModel.extractFromContext(text).catch(() => {})
          refreshAwareness(state.history).catch(() => {})
          // Prepend active file context so agent knows what the user is looking at
          const fileCtx = state.activeFile ? `[Active file: ${state.activeFile}]\n` : ""
          await handleUserMessage(state, fileCtx + (agentPrompt ?? text), { source: "typed" })
        }
        break
      }

      case "session_resume": {
        const requestedSessionId = (event.payload["sessionId"] as string | undefined)?.trim()
        if (!requestedSessionId || state.isBusy) break
        const oldSessionId = state.sessionId
        const resumedHistory = await loadSession(requestedSessionId)
        activeSessions.delete(oldSessionId)
        state.sessionId = requestedSessionId
        state.history = resumedHistory
        activeSessions.set(requestedSessionId, state)
        setTodoSession(requestedSessionId)
        setMissionContext(requestedSessionId, state.model)
        setAgentToolContext(requestedSessionId, state.model)
        setOperatorToolContext(requestedSessionId, state.model)
        send("status", {
          text: `Resumed session ${requestedSessionId.slice(0, 8)}`,
          ready: true,
          model: state.model,
          sessionId: requestedSessionId,
          messages: resumedHistory.length,
        })
        break
      }

      case "teach_response":
      case "card_flow_response": {
        const { flowId, stepIndex, action, answer } = event.payload as Record<string, unknown>
        const fid = String(flowId ?? "")
        const act = String(action ?? "")
        const ans = String(answer ?? "")
        console.log(`[card_flow] flow=${fid.slice(0, 8)} step=${stepIndex} action=${act} answer=${ans.slice(0, 60)}`)

        // Re-inject actionable responses as user messages so the agent can react
        const pending = fid ? state.pendingCardFlows.get(fid) : null
        const agentMsg = buildCardResponseMessage(act, ans, pending?.topic ?? "")
        if (agentMsg && !state.isBusy) {
          if (fid) state.pendingCardFlows.delete(fid)
          const agentPrompt = pending?.agentPrompt
          const userText = agentPrompt
            ? `${agentMsg}\n\n${agentPrompt}`
            : agentMsg
          handleUserMessage(state, userText, { source: "proactive" }).catch(console.error)
        } else if (fid) {
          state.pendingCardFlows.delete(fid)
        }
        break
      }

      case "task_status": {
        const task = getTask(event.payload["taskId"] as string)
        send("action_result", { task: task ?? null })
        break
      }

      case "status":
        send("status", {
          ready: !state.isBusy,
          model: state.model,
          sessionId: state.sessionId,
          voiceEnabled: config.voiceEnabled,
        })
        break

      default:
        send("error", { message: `Unknown event: ${event.type}` })
    }
  })

  ws.on("close", () => {
    activeSessions.delete(sessionId)
    activeSessions.delete(state.sessionId)
    cancelSpeech(state)
    state.realtimeSTT?.close()
    state.realtimeSTT = null
    console.log(`Session ${state.sessionId.slice(0, 8)} disconnected`)
  })

  ws.on("error", (err) => console.error("WS error:", err.message))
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

function cardFlowSpeechText(payload: Record<string, unknown>): string {
  const topic = String(payload["topic"] ?? "").trim()
  const steps = Array.isArray(payload["steps"]) ? payload["steps"] : []
  const firstStep = (steps[0] ?? {}) as Record<string, unknown>
  const parts = [
    String(firstStep["title"] ?? "").trim(),
    String(firstStep["content"] ?? firstStep["prompt"] ?? "").trim(),
  ]
  if (Array.isArray(firstStep["bullets"])) parts.push(firstStep["bullets"].map(String).join(". "))
  if (Array.isArray(firstStep["items"])) parts.push(firstStep["items"].map(String).join(". "))
  const body = parts.filter(Boolean).join(". ")
  return [topic, body].filter(Boolean).join(". ").slice(0, 1200)
}

function initBridges(): void {
  setClarifyCallback((question, choices) => {
    const session = getActiveShellSession()
    if (!session) return Promise.reject(new Error("No shell connected — cannot clarify"))
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        session.pendingClarify = null
        reject(new Error("Clarify timed out — user didn't respond within 120s"))
      }, 120_000)
      session.pendingClarify = (answer) => { clearTimeout(timeout); resolve(answer) }
      session.send("clarify_question", { question, choices })
      sendPresence(session, "waiting_for_approval", "needs clarification", 0.9)
    })
  })

  setApprovalCallback((cmd, reason) => {
    const session = getActiveShellSession()
    if (!session) return Promise.resolve(false)
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        session.pendingApproval = null
        resolve(false)  // deny on timeout
      }, 60_000)
      session.pendingApproval = (approved) => { clearTimeout(timeout); resolve(approved) }
      session.send("approval_request", { cmd, reason })
      sendPresence(session, "waiting_for_approval", "approval required", 0.95)
    })
  })

  setScreenshotRequester((options = {}) => {
    const session = getActiveShellSession()
    if (!session) return Promise.reject(new Error("No shell connected — cannot take screenshot"))

    return new Promise((resolve, reject) => {
      const requestId = uuidv4()
      const timeout = setTimeout(() => {
        session.pendingScreenshots.delete(requestId)
        reject(new Error("Screenshot timeout — shell did not respond within 8s"))
      }, 10_000)

      session.pendingScreenshots.set(requestId, (payload) => {
        clearTimeout(timeout)
        resolve(payload)
      })

      session.send("screenshot_request", {
        requestId,
        quality: "high",
        withGrid: Boolean(options.withGrid),
        gridColumns: options.columns,
        gridRows: options.rows,
      })
    })
  })

  setActionExecutor((payload: AutomationActionPayload) => {
    const session = getActiveShellSession()
    if (!session) return Promise.resolve({ success: false, error: "No shell connected" })

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        session.pendingAutomation.delete(payload.actionId)
        resolve({ success: false, error: "Automation timeout" })
      }, 10_000)

      session.pendingAutomation.set(payload.actionId, (result) => {
        clearTimeout(timeout)
        resolve({ success: result.success, ...(result.error ? { error: result.error } : {}) })
      })

      session.send("automation_action", payload as unknown as Record<string, unknown>)
    })
  })

  setTeachBroadcaster((payload) => {
    const session = getActiveShellSession()
    if (session) {
      session.send("card_flow_start", payload)
      speakIfEnabled(session, cardFlowSpeechText(payload))
    }
  })

  setCardFlowBroadcaster((payload) => {
    const session = getActiveShellSession()
    if (!session) return
    const flowId = String(payload["flowId"] ?? "")
    const topic  = String(payload["topic"] ?? "")
    if (flowId) {
      session.pendingCardFlows.set(flowId, { topic })
    }
    session.send("card_flow_start", payload)
    speakIfEnabled(session, cardFlowSpeechText(payload))
  })

  setClipboardBridge(
    () => {
      const session = getActiveShellSession()
      if (!session) return Promise.resolve("")

      return new Promise((resolve) => {
        const timeout = setTimeout(() => resolve(""), 3000)
        session.pendingClipboardRead.push((text) => {
          clearTimeout(timeout)
          resolve(text)
        })
        session.send("automation_action", { actionId: uuidv4(), type: "clipboard_read" })
      })
    },
    (text: string) => {
      const session = getActiveShellSession()
      if (session) {
        session.send("automation_action", { actionId: uuidv4(), type: "clipboard_write", text })
      }
      return Promise.resolve()
    }
  )
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function wireBridges(_state: SessionState): void {
  // No-op — bridges are global and initialized once via initBridges()
}

// â"€â"€ Message handling â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€â"€

async function handleAnswerOnlyMessage(state: SessionState, text: string): Promise<void> {
  if (state.isBusy) {
    state.send("status", { text: "Still on it — hang on." })
    return
  }

  state.isBusy = true
  state.generationId++
  const runId = state.generationId
  const abortController = new AbortController()
  state.currentAbortController = abortController
  state.lastProgressAt = Date.now()
  state.lastStaleNoticeAt = 0
  setPerceptionBusy(true)
  state.send("status", { text: "Answer-only eval..." })

  let finalText = ""
  try {
    const model = config.agentModel
    const provider = getProvider(model)
    const systemPrompt = [
      "You are Marrow running in benchmark answer-only mode.",
      "Return exactly the requested answer. Do not use tools, ask for approval, create todos, mention policies, or add explanation unless the task explicitly asks for it.",
    ].join("\n")

    for await (const chunk of provider.chat(
      [{ role: "user", content: text }],
      { model, systemPrompt, maxTokens: 4096, temperature: 0 } as ChatOptions,
    )) {
      if (abortController.signal.aborted || runId !== state.generationId) return
      if (chunk.type === "text") {
        finalText += chunk.delta
        state.lastProgressAt = Date.now()
        state.send("assistant_chunk", { delta: chunk.delta })
      }
    }

    if (runId !== state.generationId) return
    state.lastAssistantMessage = finalText
    state.send("assistant_done", { text: finalText })
    sendPresence(state, "watching", "ready", 0.7)
  } catch (err) {
    if (runId === state.generationId) {
      state.send("error", { message: String(err) })
      sendPresence(state, "blocked", String(err).slice(0, 180), 0.9)
    }
  } finally {
    if (runId === state.generationId) {
      state.isBusy = false
      state.currentAbortController = null
      setPerceptionBusy(false)
      recordIdleStart()
      sendPresence(state, "watching", "watching context", 0.65)
    }
  }
}

function ensureStt(state: SessionState, send: SessionState["send"]): void {
  if (state.realtimeSTT) return
  const canUseDeepgram = !!config.deepgramApiKey || (config.deepgramUseCloud && !!config.marrowCloudToken)
  if (!canUseDeepgram && !config.openaiApiKey) return

  const stt = canUseDeepgram
    ? new RealtimeSTT((evt) => sttHandler(state, evt, send))
    : new WhisperRealtimeSTT((evt) => sttHandler(state, evt, send))
  state.realtimeSTT = stt
  stt.connect().catch((err) => {
    if (state.ws.readyState === state.ws.OPEN && state.realtimeSTT === stt) {
      console.error("[STT connect failed]", err)
    }
  })
}

function cancelSpeech(state: SessionState): void {
  state.ttsGeneration++
  state.voiceOutputUntil = 0
  state.send("tts_done", { cancelled: true })
}

function shouldSpeakForSource(source: UserMessageSource | undefined): boolean {
  return source !== undefined
}

function speakIfEnabled(state: SessionState, text: string): void {
  const cleanText = text.replace(/\s+/g, " ").trim()
  if (!config.voiceEnabled || !state.isShell || !cleanText) return
  speakAsync(cleanText, state)
}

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
  if (state.isBusy) {
    if (isStopRequest(text)) {
      stopCurrentRun(state)
      return
    }
    if (state.currentRunner) {
      const redirect = behavior.stripTriggerWord(text).trim()
      state.currentRunner.steer(redirect)
      state.lastProgressAt = Date.now()
      state.lastStaleNoticeAt = 0
      state.send("status", { text: "Got it — redirecting..." })
      sendPresence(state, "working", "redirect received", 0.75)
      return
    }
    state.send("status", { text: "Still on it — hang on." })
    return
  }

  const originalText = text
  if (isStopRequest(originalText)) {
    stopCurrentRun(state)
    return
  }

  if (options.conversationFollowup) {
    text = [
      "[Voice conversation mode: this may be a follow-up to the immediately previous assistant/user turns. Bind short phrases, pronouns, and ellipses to recent chat history before treating it as a new task. Stay conversational unless the user clearly asks for action.]",
      text,
    ].join("\n")
  }

  if (!options.conversationFollowup) {
    const resolved = resolveFollowupMessage(text, state.history, state.lastAssistantMessage)
    if (resolved.changed) {
      console.log(`[followup] ${resolved.reason ?? "resolved"}: "${originalText}"`)
      text = resolved.text
    }
  }

  // Detect correction → update preferences + self-improvement tracker
  if (state.lastAssistantMessage) {
    detectAndStoreCorrection(originalText, state.lastAssistantMessage).catch(() => {})
    if (looksLikeCorrection(originalText, state.lastAssistantMessage)) {
      recordCorrection(originalText, state.lastAssistantMessage)
    }
  }

  state.isBusy = true
  const runId = ++state.generationId
  state.lastProgressAt = Date.now()
  state.lastStaleNoticeAt = 0
  setPerceptionBusy(true)
  sendPresence(state, "thinking", "classifying intent", 0.8)
  // NOTE: do NOT push user message here — AgentLoop adds it internally with
  // full context (screenshot, awareness, world model) attached. Pre-pushing
  // would cause a duplicate user turn in the conversation history.

  const isBackgroundRequest =
    /\b(in the background|while i|background|async|don'?t block|keep working)\b/i.test(text)

  if (isBackgroundRequest) {
    const mission = await startMission({
      goal: originalText,
      context: "Started from the chat as a background mission. Continue without blocking the user, verify progress, and stop at approval boundaries.",
      sessionId: state.sessionId,
      model: state.model,
      history: state.history,
    })
    const message = `Started background mission ${mission.id.slice(0, 8)}. You can ask "mission status ${mission.id.slice(0, 8)}" or use mission(action: "status").`
    state.send("status", { text: message })
    state.send("assistant_done", { text: message, missionId: mission.id, background: true })
    speakIfEnabled(state, message)
    recordEpisode({
      timestamp: Date.now(),
      sessionId: state.sessionId,
      type: "tool_executed",
      summary: `Background mission: ${originalText.slice(0, 100)}`,
      detail: { missionId: mission.id },
      tags: ["background", "mission"],
    })
    sendPresence(state, "working", `mission ${mission.id.slice(0, 8)}`, 0.75)
    state.isBusy = false
    setPerceptionBusy(false)
    recordIdleStart()
    return
  }

  state.send("status", { text: "On it..." })

  const abortController = new AbortController()
  state.currentAbortController = abortController

  const timeoutId: ReturnType<typeof setTimeout> | null = null

  let taskRunId = ""
  let taskStartedAt = 0
  try {
    const intent = await classifyIntent(text, state.history, state.model)
    const intentFrame = buildIntentFrame(text, intent)
    recordIntentFrame({
      userMessage: intentFrame.userMessage,
      mode: intentFrame.mode,
      desiredAutonomy: intentFrame.desiredAutonomy,
      domain: intentFrame.domain,
      risk: intentFrame.risk,
      successCondition: intentFrame.successCondition,
      deadline: intentFrame.deadline,
      whetherToInterrupt: intentFrame.whetherToInterrupt,
      primaryTool: intentFrame.primaryTool,
    })

    // High-risk actions always ask first (sends email, deletes files, deploys to prod, etc.)
    let plannedSteps: unknown[] = []
    if (intent.type === "high_risk") {
      state.send("status", { text: "Planning..." })
      sendPresence(state, "thinking", "planning a gated action", 0.82)
      const plan = await planTask(text, state.history, state.model, intent)
      plannedSteps = plan.steps
      if (plan.needsConfirmation) {
        const planText = `Here's my plan:\n${plan.steps.map((s) => `${s.index}. ${s.description}`).join("\n")}\n\nSome steps need your approval. Proceed?`
        state.send("proactive_surface", {
          text: planText,
          requiresConfirmation: true,
          planSteps: plan.steps,
        })
        speakIfEnabled(state, planText)
        sendPresence(state, "waiting_for_approval", "plan needs confirmation", 0.95)
        return
      }
    }

    // Route: complex multi-step tasks â†' TaskExecutor (100 steps, recon/plan/verify mindset)
    //         simple or conversational â†' AgentLoop (25 steps, responsive)
    const useExecutor = intent.type === "multi" || intent.risk === "high"

    const runnerOpts = {
      model: state.model,
      history: state.history,
      sessionId: state.sessionId,
      abortSignal: abortController.signal,
      onChunk: (delta: string) => {
        if (runId !== state.generationId) return
        state.lastProgressAt = Date.now()
        state.send("assistant_chunk", { delta })
      },
      onToolStart: (name: string, input: Record<string, unknown>) => {
        if (runId !== state.generationId) return
        state.lastProgressAt = Date.now()
        const display = describeToolActivity(name, input)
        state.send("tool_start", { name, input, display })
        state.send("status", { text: display })
      },
      onToolDone: (name: string, result: unknown, durationMs: number, input: Record<string, unknown>) => {
        if (runId !== state.generationId) return
        state.lastProgressAt = Date.now()
        state.send("tool_done", { name, result, durationMs })
        recordAction({
          sessionId: state.sessionId,
          toolName: name,
          input,
          result: result as import("../../protocol/types.js").ToolResult,
          risk: getToolRisk(name),
        })
      },
    }

    if (useExecutor) {
      state.send("status", { text: "On it — investigating..." })
      sendPresence(state, "working", "investigating with task runtime", 0.82)
    } else {
      state.send("status", { text: "On it..." })
      sendPresence(state, "working", "responding", 0.78)
    }

    taskStartedAt = Date.now()
    const taskDraft = buildTaskRuntimeDraft({
      sessionId: state.sessionId,
      userMessage: originalText,
      intent,
      intentFrame,
      plannedSteps,
      useExecutor,
    })
    taskRunId = createTaskRun(taskDraft.record)

    const runner = useExecutor ? new TaskExecutor(runnerOpts) : new AgentLoop(runnerOpts)
    state.currentRunner = runner
    const runnerText = options.source === "voice"
      ? [POINTING_INSTRUCTION, text].join("\n\n")
      : text
    let result = await runner.run(runnerText)
    if (runId !== state.generationId) return
    const pointed = extractPointTarget(result.finalText)
    if (pointed.text !== result.finalText) {
      result = { ...result, finalText: pointed.text }
    }
    state.currentRunner = null
    state.history = result.history
    state.lastAssistantMessage = result.finalText
    await saveSession(state.sessionId, state.history)
    const completion = completeTaskRuntime({
      taskRunId,
      intentFrame,
      result,
      startedAt: taskStartedAt,
    })
    updateTaskRun(taskRunId, completion.patch)
    recordOutcomeEvent(completion.outcome)

    // Record episode with user request + what was achieved (for future recall)
    const episodeSummary = result.finalText
      ? `${originalText.slice(0, 60)} â†' ${result.finalText.slice(0, 120)}`
      : originalText.slice(0, 120)
    recordEpisode({
      timestamp: Date.now(),
      sessionId: state.sessionId,
      type: "task_completed",
      summary: episodeSummary,
      detail: { steps: result.steps, userMessage: originalText.slice(0, 200), source: options.source ?? "typed" },
      tags: [],
    })

    state.send("assistant_done", { text: result.finalText })
    if (pointed.point) {
      state.send("pointer_target", {
        x: pointed.point.x,
        y: pointed.point.y,
        label: pointed.point.label ?? "",
        text: result.finalText.slice(0, 180),
      })
    }
    sendPresence(state, "watching", "ready", 0.7)
    if (options.source === "voice") {
      behavior.startConversationHold(90, "voice follow-up")
      state.send("status", { text: "Listening for follow-up..." })
    }
    if (shouldSpeakForSource(options.source)) speakIfEnabled(state, result.finalText)
    // Fire-and-forget: extract memorable facts from this turn
    autoExtractFacts(originalText, result.finalText).catch(() => {})

    // Collect all tools used this run (shared by skill gen + workflow learner).
    // Runners track this directly because streamed tool calls are not stored
    // as structured tool_use parts in conversation history.
    const toolsUsed = result.toolsUsed

    // Auto-generate a reusable skill if this was a complex task
    maybeAutoGenerateSkill(originalText, result.finalText, toolsUsed, state.model).catch(() => {})

    // Self-improvement: analyze accumulated corrections if enough have built up
    maybeSelfImprove().catch(() => {})

    // Record tool sequence for workflow learning
    if (toolsUsed.length >= 2) {
      recordToolSequence(toolsUsed, originalText).then(async () => {
        const proposal = await analyzeAndPropose()
        if (proposal) {
          const msg = formatWorkflowProposal(proposal.pattern, proposal.examples)
          state.send("proactive_surface", { text: msg, requiresConfirmation: true, topic: "workflow_proposal" })
          speakIfEnabled(state, msg)
        }
      }).catch(() => {})
    }

    // Mark proactive topic as responded-to if user's message followed a recent surface
    recordResponse("_any").catch(() => {})
  } catch (err) {
    if (runId !== state.generationId) return
    if (taskRunId) {
      updateTaskRun(taskRunId, failTaskRuntime({ error: err }))
    }
    state.send("error", { message: String(err) })
    sendPresence(state, "blocked", String(err).slice(0, 180), 0.9)
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId)
    if (runId === state.generationId) {
      state.isBusy = false
      state.currentAbortController = null
      state.currentRunner = null
      setPerceptionBusy(false)
      recordIdleStart()
      sendPresence(state, "watching", "watching context", 0.65)
      // Fire-and-forget skill curator (runs only when idle 2+ hours + 7+ days since last run)
      maybeRunCurator().catch(() => {})
    }
  }
}

function describeToolActivity(name: string, input: Record<string, unknown>): string {
  const text = (v: unknown, fallback = "") => String(v ?? fallback).trim()
  const path = text(input["path"] ?? input["file"] ?? input["cwd"])
  const command = text(input["command"] ?? input["cmd"])
  const appName = text(input["appName"] ?? input["name"])
  const url = text(input["url"])

  switch (name) {
    case "app_launch":
    case "app_launch_verified":
      return appName ? `Opening ${appName}` : "Opening an app"
    case "app_focus_by_name":
    case "app_focus_by_name_verified":
      return appName ? `Switching to ${appName}` : "Switching apps"
    case "window_focus_verified":
      return text(input["title"]) ? `Switching to ${text(input["title"])}` : "Switching windows"
    case "open_url":
      return url ? "Opening a web page" : "Opening the browser"
    case "screenshot":
      return "Looking at the screen"
    case "find_element":
      return "Finding the right thing to click"
    case "click_element":
      return "Clicking the described control"
    case "type_into_element":
      return "Typing into the described field"
    case "mouse_click":
      return "Clicking the selected spot"
    case "mouse_move":
      return "Moving the pointer"
    case "keyboard_type":
      return "Typing into the current app"
    case "keyboard_key":
      return "Pressing a keyboard shortcut"
    case "scroll":
      return "Scrolling the current view"
    case "computer_use":
      return "Working through the screen step by step"
    case "browser_use":
      return "Using the browser to complete the task"
    case "browser_use_health":
      return "Checking the browser operator"
    case "browser_use_setup":
      return "Installing the browser operator runtime"
    case "browser_use_reset":
      return "Resetting the browser session"
    case "browser_navigate":
      return "Reading a web page"
    case "web_search":
      return "Searching the web"
    case "read_file":
      return path ? `Reading ${shortenPath(path)}` : "Reading a file"
    case "write_file":
    case "edit_file":
    case "patch":
    case "apply_diff":
      return path ? `Updating ${shortenPath(path)}` : "Updating a local file"
    case "delete_file":
      return path ? `Preparing to delete ${shortenPath(path)}` : "Preparing a delete action"
    case "list_dir":
      return path ? `Checking ${shortenPath(path)}` : "Checking a folder"
    case "search_files":
    case "code_search":
      return "Searching the project files"
    case "get_diagnostics":
      return "Checking for code errors"
    case "run_tests":
      return "Running the test/check suite"
    case "run_shell":
    case "run_shell_streaming":
      return command ? `Running a local check: ${summarizeCommand(command)}` : "Running a local command"
    case "git":
      return `Checking version control${input["action"] ? `: ${input["action"]}` : ""}`
    case "stage_artifact":
      return "Preparing something for your review"
    case "email_read":
      return "Reading email"
    case "email_send":
      return "Preparing an email action"
    case "calendar_read":
      return "Checking your calendar"
    case "calendar_create_event":
      return "Preparing a calendar event"
    case "memory_query":
    case "memory_list":
    case "session_search":
      return "Checking memory"
    case "memory_store":
      return "Saving something to memory"
    case "skill_search":
    case "skill_view":
    case "skill_run":
      return "Checking the skill library"
    case "skill_save":
    case "skill_edit":
      return "Improving a reusable skill"
    case "mission":
      return `Managing a background mission${input["action"] ? `: ${input["action"]}` : ""}`
    case "teach_lesson":
      return input["topic"] ? `Opening interactive lesson: ${String(input["topic"]).slice(0, 50)}` : "Launching teaching overlay"
    case "card_flow":
      return input["topic"] ? `Surfacing card: ${String(input["topic"]).slice(0, 50)}` : "Launching interactive card"
    default:
      return humanizeToolName(name)
  }
}

function shortenPath(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean)
  return parts.slice(-2).join("/") || path
}

function summarizeCommand(command: string): string {
  const c = command.replace(/\s+/g, " ").trim()
  if (/\bnpm\s+run\s+check\b/.test(c)) return "checking the app for code errors"
  if (/\bnpm\s+(?:run\s+)?test\b/.test(c)) return "running tests"
  if (/\bnpm\s+run\s+build\b/.test(c)) return "building the app"
  if (/\btsc\b/.test(c)) return "checking TypeScript"
  if (/\bdotnet\s+build\b/.test(c)) return "building the Windows app"
  if (/\bgit\s+status\b/.test(c)) return "checking changed files"
  if (/\brg\b|\bgrep\b/.test(c)) return "searching files"
  return c.length > 70 ? `${c.slice(0, 67)}...` : c
}

function humanizeToolName(name: string): string {
  return name
    .replace(/_/g, " ")
    .replace(/\b\w/g, (m) => m.toUpperCase())
}

function buildCardResponseMessage(action: string, answer: string, topic: string): string | null {
  const t = topic ? `"${topic}"` : "card"
  switch (action) {
    case "choice_selected":   return `[Card: User selected "${answer}" for ${t}]`
    case "input_submitted":   return `[Card: User entered "${answer}" for ${t}]`
    case "confirmed":         return `[Card: User confirmed ${t}]`
    case "declined":          return `[Card: User declined ${t}]`
    case "checklist_done":    return `[Card: User completed checklist for ${t}]`
    default:                  return null  // quiz, dismiss, closed — no action needed
  }
}

function isPushToTalkActive(state: SessionState): boolean {
  return state.pushToTalkActive || Date.now() < state.pushToTalkUntil
}

function shouldSurfaceVoiceActivity(state: SessionState, partial = ""): boolean {
  return isPushToTalkActive(state) ||
    behavior.attentionFilter === "all" ||
    behavior.passiveActive ||
    behavior.isConversationHoldActive ||
    behavior.hasTriggerWord(partial)
}

function shouldSurfaceLowConfidence(state: SessionState, text: string): boolean {
  return isPushToTalkActive(state) || behavior.hasTriggerWord(text) || behavior.isConversationHoldActive
}

function isLikelyConversationalFollowup(text: string): boolean {
  const cleaned = text.toLowerCase().replace(/[^\w\s']/g, " ").replace(/\s+/g, " ").trim()
  if (!cleaned) return false
  if (/^(?:thanks? for watching|subscribe|you)$/.test(cleaned)) return false
  if (/^(?:yeah|yes|yep|no|nah|why|how|continue|go on|okay|ok|right|exactly|true|same)$/.test(cleaned)) return true
  if (/\b(?:tell me more|what do you mean|say more|keep going|explain|why is that|how so|i mean|i meant|what about|and then|so what|wait)\b/.test(cleaned)) return true
  return cleaned.split(/\s+/).length >= 3 && cleaned.length <= 90
}

function sttHandler(state: SessionState, evt: import("./voice/stt.js").TranscriptEvent, send: SessionState["send"]): void {
  switch (evt.type) {
    case "speech_started":
      state.partialTranscript = ""
      if (shouldSurfaceVoiceActivity(state)) {
        send("status", { text: "Listening—" })
        send("proactive_surface", { text: "", requiresConfirmation: false, _showOverlay: true })
      }
      break
    case "delta":
      state.partialTranscript += evt.text
      if (shouldSurfaceVoiceActivity(state, state.partialTranscript)) {
        send("status", { text: `Hearing: ${state.partialTranscript}` })
      }
      break
    case "speech_stopped":
      if (shouldSurfaceVoiceActivity(state, state.partialTranscript)) {
        send("status", { text: "Transcribing—" })
      }
      break
    case "final": {
      state.partialTranscript = ""
      const hasWakeWord = behavior.hasTriggerWord(evt.text)
      const fromPushToTalk = isPushToTalkActive(state)
      const isConversationFollowup = !fromPushToTalk && !hasWakeWord && behavior.attentionFilter === "directed" && behavior.isConversationHoldActive
      const trust = assessTranscriptTrust(evt.text)
      const isLikelyVoiceEcho = Date.now() < state.voiceOutputUntil
      if (isLikelyVoiceEcho) {
        console.log(`[STT] ignored during TTS echo window: "${evt.text}"`)
        break
      }
      if ((fromPushToTalk || hasWakeWord || isConversationFollowup) && behavior.isConversationEndCommand(evt.text)) {
        behavior.endConversationHold()
        send("status", { text: "Okay — I'll stay quiet." })
        break
      }
      if (!trust.ok && !behavior.passiveActive && !hasWakeWord && !fromPushToTalk) {
        if (isConversationFollowup && isLikelyConversationalFollowup(evt.text)) {
          console.log(`[STT] accepted short conversational follow-up (${trust.reason}, ${trust.score.toFixed(2)}): "${evt.text}"`)
        } else {
          console.log(`[STT] Low confidence gate (${trust.reason}, ${trust.score.toFixed(2)}): "${evt.text}"`)
          if (behavior.isConversationHoldActive) {
            maybeSurfaceLowConfidence(state, evt.text)
          }
          break
        }
      }
      console.log(`[STT] "${evt.text}" [filter=${behavior.attentionFilter} ptt=${fromPushToTalk} passive=${behavior.passiveActive} hold=${behavior.isConversationHoldActive} trust=${trust.score.toFixed(2)}]`)
      pushSignal({
        type: "audio_transcript",
        value: evt.text,
        timestamp: Date.now(),
        source: behavior.passiveActive ? "passive_audio" : "voice_stt",
      })

      // Passive listen mode: buffer transcript, don't trigger agent
      if (behavior.passiveActive) {
        behavior.addToPassiveBuffer(evt.text)
        // If the listen window just expired, auto-trigger analysis
        if (behavior.isPassiveExpired()) {
          const { goal, transcript } = behavior.stopPassiveListen()
          const prompt = `Passive listen complete. Goal: "${goal}"\n\nTranscript:\n${transcript}\n\nAnalyze this for the stated goal.`
          handleUserMessage(state, prompt, { source: "passive_audio" }).catch(console.error)
        }
        break
      }

      // Attention filter: 'mute' or 'directed' (must contain trigger word)
      if (!fromPushToTalk && !behavior.shouldProcessTranscription(evt.text)) {
        if (trust.ok && behavior.isSafeLocalVoiceCommand(evt.text)) {
          console.log(`[STT] accepted safe local command without wake word: "${evt.text}"`)
        } else {
          console.log(`[STT] filtered out (mode=${behavior.attentionFilter})`)
          break
        }
      }

      const userText = hasWakeWord ? behavior.stripTriggerWord(evt.text) : evt.text.trim()
      if (/^(?:stop|pause|be quiet|mute|snooze|stop talking)$/i.test(userText.trim()) && state.isBusy) {
        stopCurrentRun(state)
        send("status", { text: "Stopped." })
        break
      }
      behavior.startConversationHold(90, fromPushToTalk ? "push-to-talk" : hasWakeWord ? "wake-word conversation" : "voice follow-up")
      handleUserMessage(state, userText, { source: "voice", conversationFollowup: isConversationFollowup }).catch(console.error)
      break
    }
    case "low_confidence": {
      state.partialTranscript = ""
      const shouldSurface = shouldSurfaceLowConfidence(state, evt.text)
      console.log(`[STT] Low confidence: "${evt.text}" [filter=${behavior.attentionFilter} ptt=${isPushToTalkActive(state)} surface=${shouldSurface}]`)
      if (shouldSurface) {
        maybeSurfaceLowConfidence(state, evt.text)
      }
      break
    }
    case "error":
      console.error("[STT error]", evt.message)
      break
  }
}

function maybeSurfaceLowConfidence(state: SessionState, text: string): void {
  const now = Date.now()
  if (now - state.lastLowConfidenceAt < 10_000) return
  state.lastLowConfidenceAt = now
  state.send("status", { text: "Didn't catch that — say it again?" })
  const surfaceText = `Didn't catch that clearly — could you repeat? (heard: "${text}")`
  state.send("proactive_surface", {
    text: surfaceText,
    requiresConfirmation: false,
    _showOverlay: true,
  })
  speakIfEnabled(state, surfaceText)
}

let ttsChain: Promise<void> = Promise.resolve()

function speakAsync(text: string, state: SessionState): void {
  if (behavior.isSilenced) {
    console.log(`[TTS] Silenced — skipping: "${text.slice(0, 40)}..."`)
    return
  }
  const ttsRunId = state.ttsGeneration
  ttsChain = ttsChain.then(async () => {
    if (state.ttsGeneration !== ttsRunId || state.ws.readyState !== state.ws.OPEN) return
    if (behavior.isSilenced) return
    console.log(`[TTS] Streaming: "${text.slice(0, 60)}..."`)
    state.voiceOutputUntil = Date.now() + 8_000
    let i = 0
    for await (const { audioBase64, format } of synthesizeStream(text)) {
      if (state.ttsGeneration !== ttsRunId || state.ws.readyState !== state.ws.OPEN) break
      if (behavior.isSilenced) break
      state.voiceOutputUntil = Date.now() + 6_000
      i++
      console.log(`[TTS] chunk ${i} (${Math.round(audioBase64.length * 0.75 / 1024)}KB)`)
      state.send("tts_chunk", { data: audioBase64, format, final: false })
    }
    if (state.ttsGeneration !== ttsRunId || state.ws.readyState !== state.ws.OPEN) return
    state.voiceOutputUntil = Date.now() + 4_000
    state.send("tts_done", {})
  }).catch((err) => console.error("[TTS] Error:", err))
}

process.on("SIGTERM", () => wss.close(() => process.exit(0)))
process.on("SIGINT", () => wss.close(() => process.exit(0)))

