import type {
  AudioChunkPayload,
  AutomationResultPayload,
  MarrowEvent,
  Message,
  ScreenshotResponsePayload,
} from "../../../protocol/types.js"
import type { PresenceMode } from "../context/perception_state.js"
import { isStopRequest } from "../brain/router.js"
import { handleAnswerOnlyMessage } from "../brain/answer_only.js"
import { config } from "../config.js"
import { pushSignal } from "../context/buffer.js"
import { refreshAwareness } from "../context/session_awareness.js"
import { recordIdleStart } from "../agent/curator.js"
import { setPerceptionBusy } from "../agent/perception.js"
import { loadSession } from "../session/store.js"
import { getTask } from "../tasks/queue.js"
import { setTodoSession } from "../tools/todo.js"
import { setAgentToolContext, setMissionContext, setOperatorToolContext, worldModel } from "../tools/index.js"
import { ensureRealtimeStt, type VoiceStt } from "../voice/controller.js"
import { cancelSpeech, speakIfEnabled } from "../voice/output.js"

type PendingScreenshot = (payload: { data: string; width: number; height: number; ocrText?: string; gridAnnotated?: boolean }) => void
type PendingAutomation = (result: { success: boolean; error?: string }) => void
type PendingClipboardRead = (text: string) => void
type UserMessageSource = "typed" | "voice" | "proactive" | "passive_audio"

export interface TransportSessionState {
  sessionId: string
  history: Message[]
  realtimeSTT: VoiceStt | null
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
  ws: { readyState: number; OPEN: number }
  send: (type: MarrowEvent["type"], payload: Record<string, unknown>) => void
}

export interface SessionControllerDeps<S extends TransportSessionState> {
  activeSessions: Map<string, S>
  startSharedPerceptionLoop: () => void
  resolvePendingApprovalFromText: (state: S, text: string) => boolean
  handleUserMessage: (state: S, text: string, options?: { source?: UserMessageSource; conversationFollowup?: boolean }) => Promise<void>
  stopCurrentRun: (state: S) => void
  sendPresence: (state: S, mode: PresenceMode, detail: string, confidence: number) => void
  sendPerceptionPresence: (state: S) => void
}

export async function handleSessionRawMessage<S extends TransportSessionState>(
  state: S,
  raw: Buffer | string,
  isBinary: boolean,
  deps: SessionControllerDeps<S>
): Promise<void> {
  state.lastActivity = Date.now()

  if (isBinary && Buffer.isBuffer(raw)) {
    ensureRealtimeStt(state, {
      handleUserMessage: deps.handleUserMessage,
      stopCurrentRun: deps.stopCurrentRun,
      speakIfEnabled,
    })
    state.realtimeSTT?.sendAudio(raw)
    return
  }

  let event: MarrowEvent
  try {
    event = JSON.parse(raw.toString()) as MarrowEvent
  } catch {
    state.send("error", { message: "Invalid JSON" })
    return
  }

  switch (event.type) {
    case "context_update": {
      state.isShell = true
      deps.startSharedPerceptionLoop()
      const { signalType, value, source } = event.payload as Record<string, string | undefined>
      if (signalType && value) {
        pushSignal({
          type: signalType as Parameters<typeof pushSignal>[0]["type"],
          value,
          timestamp: event.timestamp,
          ...(source ? { source } : {}),
        })
        if (signalType === "selected_text" || signalType === "window_title") {
          worldModel.extractFromContext(value).catch(() => {})
        }
        if (signalType === "active_file" && value) {
          state.activeFile = value
        }
        deps.sendPerceptionPresence(state)
      }
      break
    }

    case "clipboard_update": {
      const text = event.payload["text"] as string
      pushSignal({ type: "clipboard", value: text, timestamp: event.timestamp })
      const resolve = state.pendingClipboardRead.shift()
      if (resolve) resolve(text)
      break
    }

    case "screenshot_response": {
      const payload = event.payload as unknown as ScreenshotResponsePayload
      if (payload.data && payload.width && payload.height) {
        pushSignal({
          type: "screen_frame",
          value: `screenshot:${payload.width}x${payload.height}:${payload.data.slice(-32)}`,
          timestamp: event.timestamp,
          source: payload.gridAnnotated ? "screenshot_grid" : "screenshot",
        })
      }
      if (payload.ocrText?.trim()) {
        pushSignal({
          type: "screen_ocr",
          value: payload.ocrText.slice(0, 8000),
          timestamp: event.timestamp,
          source: "screenshot_ocr",
        })
      }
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
      ensureRealtimeStt(state, {
        handleUserMessage: deps.handleUserMessage,
        stopCurrentRun: deps.stopCurrentRun,
        speakIfEnabled,
      })
      state.send("status", { text: "Listening..." })
      break
    }

    case "voice_input_state": {
      state.isShell = true
      ensureRealtimeStt(state, {
        handleUserMessage: deps.handleUserMessage,
        stopCurrentRun: deps.stopCurrentRun,
        speakIfEnabled,
      })
      const active = Boolean(event.payload["active"])
      state.pushToTalkActive = active
      state.pushToTalkUntil = Date.now() + (active ? 10 * 60_000 : 1_500)
      if (active) cancelSpeech(state)
      state.send("status", { text: active ? "Listening..." : "Transcribing..." })
      deps.sendPresence(state, active ? "thinking" : "working", active ? "push-to-talk" : "transcribing", 0.75)
      break
    }

    case "audio_chunk": {
      ensureRealtimeStt(state, {
        handleUserMessage: deps.handleUserMessage,
        stopCurrentRun: deps.stopCurrentRun,
        speakIfEnabled,
      })
      const payload = event.payload as unknown as AudioChunkPayload
      const pcm = Buffer.from(payload.data, "base64")
      state.realtimeSTT?.sendAudio(pcm)
      break
    }

    case "stop_generation": {
      deps.stopCurrentRun(state)
      break
    }

    case "steer": {
      const steerText = (event.payload["text"] as string | undefined)?.trim()
      if (steerText && state.currentRunner) {
        state.currentRunner.steer(steerText)
        state.send("status", { text: "Got it - adjusting..." })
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
        if (deps.resolvePendingApprovalFromText(state, text)) break
        if (evalMode === "answer_only") {
          await handleAnswerOnlyMessage(state, text, {
            sendPresence: deps.sendPresence,
            setPerceptionBusy,
            recordIdleStart,
          })
          break
        }
        if (isStopRequest(text) && state.isBusy) {
          deps.stopCurrentRun(state)
          break
        }
        worldModel.extractFromContext(text).catch(() => {})
        refreshAwareness(state.history).catch(() => {})
        await deps.handleUserMessage(state, agentPrompt ?? text, { source: "typed" })
      }
      break
    }

    case "session_resume": {
      const requestedSessionId = (event.payload["sessionId"] as string | undefined)?.trim()
      if (!requestedSessionId || state.isBusy) break
      const oldSessionId = state.sessionId
      const resumedHistory = await loadSession(requestedSessionId)
      deps.activeSessions.delete(oldSessionId)
      state.sessionId = requestedSessionId
      state.history = resumedHistory
      deps.activeSessions.set(requestedSessionId, state)
      setTodoSession(requestedSessionId)
      setMissionContext(requestedSessionId, state.model)
      setAgentToolContext(requestedSessionId, state.model)
      setOperatorToolContext(requestedSessionId, state.model)
      state.send("status", {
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

      const pending = fid ? state.pendingCardFlows.get(fid) : null
      const agentMsg = buildCardResponseMessage(act, ans, pending?.topic ?? "")
      if (agentMsg && !state.isBusy) {
        if (fid) state.pendingCardFlows.delete(fid)
        const agentPrompt = pending?.agentPrompt
        const userText = agentPrompt
          ? `${agentMsg}\n\n${agentPrompt}`
          : agentMsg
        deps.handleUserMessage(state, userText, { source: "proactive" }).catch(console.error)
      } else if (fid) {
        state.pendingCardFlows.delete(fid)
      }
      break
    }

    case "task_status": {
      const task = getTask(event.payload["taskId"] as string)
      state.send("action_result", { task: task ?? null })
      break
    }

    case "status":
      state.send("status", {
        ready: !state.isBusy,
        model: state.model,
        sessionId: state.sessionId,
        voiceEnabled: config.voiceEnabled,
      })
      break

    default:
      state.send("error", { message: `Unknown event: ${event.type}` })
  }
}

export function handleSessionClose<S extends TransportSessionState>(
  state: S,
  originalSessionId: string,
  activeSessions: Map<string, S>
): void {
  activeSessions.delete(originalSessionId)
  activeSessions.delete(state.sessionId)
  cancelSpeech(state)
  state.realtimeSTT?.close()
  state.realtimeSTT = null
  console.log(`Session ${state.sessionId.slice(0, 8)} disconnected`)
}

function buildCardResponseMessage(action: string, answer: string, topic: string): string | null {
  const t = topic ? `"${topic}"` : "card"
  switch (action) {
    case "choice_selected":   return `[Card: User selected "${answer}" for ${t}]`
    case "input_submitted":   return `[Card: User entered "${answer}" for ${t}]`
    case "confirmed":         return `[Card: User confirmed ${t}]`
    case "declined":          return `[Card: User declined ${t}]`
    case "checklist_done":    return `[Card: User completed checklist for ${t}]`
    default:                  return null
  }
}
