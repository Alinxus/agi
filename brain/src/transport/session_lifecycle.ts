import type { WebSocket } from "ws"
import { v4 as uuidv4 } from "uuid"
import type { MarrowEvent } from "../../../protocol/types.js"
import { config } from "../config.js"
import { loadSession } from "../session/store.js"
import { shouldRunBriefing, generateBriefing } from "../startup/briefing.js"
import { setTodoSession } from "../tools/todo.js"
import { setAgentToolContext, setMissionContext, setOperatorToolContext, worldModel } from "../tools/index.js"
import { speakProactiveIfEnabled } from "../voice/output.js"
import {
  handleSessionClose,
  handleSessionRawMessage,
  type SessionControllerDeps,
  type TransportSessionState,
} from "./session_controller.js"

export interface SessionLifecycleDeps extends Omit<SessionControllerDeps<TransportSessionState>, "activeSessions"> {
  activeSessions: Map<string, TransportSessionState>
  newId: () => string
}

export function attachSession(
  ws: WebSocket,
  deps: SessionLifecycleDeps
): void {
  const sessionId = deps.newId()

  const send = (type: MarrowEvent["type"], payload: Record<string, unknown>): void => {
    if (ws.readyState !== ws.OPEN) return
    ws.send(JSON.stringify({ type, payload, timestamp: Date.now(), id: uuidv4() }))
  }

  const state: TransportSessionState = {
    sessionId,
    ws,
    history: [],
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

  deps.activeSessions.set(sessionId, state)
  setTodoSession(sessionId)
  setMissionContext(sessionId, state.model)
  setAgentToolContext(sessionId, state.model)
  setOperatorToolContext(sessionId, state.model)

  loadSession(sessionId).then(async (history) => {
    state.history = history
    send("status", { ready: true, model: state.model, sessionId })

    setTimeout(async () => {
      if (ws.readyState !== ws.OPEN || !state.isShell) return

      if (shouldRunBriefing()) {
        const brief = await generateBriefing()
        if (brief && ws.readyState === ws.OPEN) {
          send("proactive_surface", { text: brief, requiresConfirmation: false, topic: "morning_briefing" })
          speakProactiveIfEnabled(state, brief)
        }
      }

      const entityCount = worldModel.toPromptContext().length
      if (entityCount < 20 && ws.readyState === ws.OPEN) {
        const onboardingText = "I'm Marrow - I live on this computer and help you get things done. What are you working on right now, and is there anything you'd like me to know about you or your work?"
        send("proactive_surface", {
          text: onboardingText,
          requiresConfirmation: false,
          topic: "onboarding",
        })
        speakProactiveIfEnabled(state, onboardingText)
      }
    }, 3000)
  })

  ws.on("message", (raw: Buffer | string, isBinary: boolean) => {
    handleSessionRawMessage(state, raw, isBinary, deps).catch(console.error)
  })

  ws.on("close", () => handleSessionClose(state, sessionId, deps.activeSessions))
  ws.on("error", (err) => console.error("WS error:", err.message))
}
