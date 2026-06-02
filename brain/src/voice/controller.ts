import type { MarrowEvent } from "../../../protocol/types.js"
import { behavior } from "../brain/behavior.js"
import { config } from "../config.js"
import { pushSignal } from "../context/buffer.js"
import { parseQuickAction } from "../interaction/quick_actions.js"
import { assessTranscriptTrust, RealtimeSTT, WhisperRealtimeSTT, type TranscriptEvent } from "./stt.js"

export type VoiceStt = RealtimeSTT | WhisperRealtimeSTT
export type VoiceInputSource = "voice" | "passive_audio"

export interface VoiceControllerState {
  realtimeSTT: VoiceStt | null
  ws: { readyState: number; OPEN: number }
  partialTranscript: string
  pushToTalkActive: boolean
  pushToTalkUntil: number
  voiceOutputUntil: number
  lastLowConfidenceAt: number
  lastVoiceActivityAt?: number
  isBusy: boolean
  send: (type: MarrowEvent["type"], payload: Record<string, unknown>) => void
}

export interface VoiceControllerDeps<S extends VoiceControllerState> {
  handleUserMessage: (
    state: S,
    text: string,
    options: { source?: VoiceInputSource; conversationFollowup?: boolean }
  ) => Promise<void>
  stopCurrentRun: (state: S) => void
  speakIfEnabled: (state: S, text: string) => void
}

export function ensureRealtimeStt<S extends VoiceControllerState>(
  state: S,
  deps: VoiceControllerDeps<S>
): void {
  if (state.realtimeSTT) return
  const canUseCloudDeepgram = config.deepgramUseCloud && !!config.marrowCloudToken && !!config.marrowCloudDeviceSecret
  const canUseDeepgram = !!config.deepgramApiKey || canUseCloudDeepgram
  if (!canUseDeepgram && !config.openaiApiKey) return

  const stt = canUseDeepgram
    ? new RealtimeSTT((evt) => handleTranscriptEvent(state, evt, deps))
    : new WhisperRealtimeSTT((evt) => handleTranscriptEvent(state, evt, deps))
  state.realtimeSTT = stt
  stt.connect().catch((err) => {
    if (state.ws.readyState === state.ws.OPEN && state.realtimeSTT === stt) {
      console.error("[STT connect failed]", err)
    }
  })
}

export function isPushToTalkActive(state: VoiceControllerState): boolean {
  return state.pushToTalkActive || Date.now() < state.pushToTalkUntil
}

export function handleTranscriptEvent<S extends VoiceControllerState>(
  state: S,
  evt: TranscriptEvent,
  deps: VoiceControllerDeps<S>
): void {
  switch (evt.type) {
    case "speech_started":
      state.partialTranscript = ""
      if (shouldSurfaceVoiceActivity(state)) {
        surfaceVoiceActivity(state, "Listening...")
      }
      break
    case "delta":
      state.partialTranscript += evt.text
      if (shouldSurfaceVoiceActivity(state, state.partialTranscript)) {
        state.send("status", { text: `Hearing: ${state.partialTranscript}` })
      }
      break
    case "speech_stopped":
      if (shouldSurfaceVoiceActivity(state, state.partialTranscript)) {
        state.send("status", { text: "Transcribing-" })
      }
      break
    case "final":
      handleFinalTranscript(state, evt.text, deps)
      break
    case "low_confidence":
      state.partialTranscript = ""
      handleLowConfidence(state, evt.text, deps)
      break
    case "error":
      console.error("[STT error]", evt.message)
      if (/realtime beta api is no longer supported/i.test(evt.message)) {
        state.realtimeSTT?.close()
        state.realtimeSTT = null
        console.warn("[STT] Closed unsupported realtime session; it will not be reused for this connection.")
      }
      break
  }
}

function handleFinalTranscript<S extends VoiceControllerState>(
  state: S,
  text: string,
  deps: VoiceControllerDeps<S>
): void {
  state.partialTranscript = ""
  const hasWakeWord = behavior.hasTriggerWord(text)
  const fromPushToTalk = isPushToTalkActive(state)
  const isConversationFollowup = !fromPushToTalk && !hasWakeWord && behavior.attentionFilter === "directed" && behavior.isConversationHoldActive
  const trust = assessTranscriptTrust(text)
  const isLikelyVoiceEcho = Date.now() < state.voiceOutputUntil
  const earlyUserText = hasWakeWord ? behavior.stripTriggerWord(text) : text.trim()
  const explicitVoiceControl = (hasWakeWord || fromPushToTalk) && isImmediateVoiceControl(earlyUserText)
  if (isLikelyVoiceEcho && !fromPushToTalk && !explicitVoiceControl) {
    console.log(`[STT] ignored during TTS echo window: "${text}"`)
    return
  }
  if (!explicitVoiceControl && (fromPushToTalk || hasWakeWord || isConversationFollowup) && behavior.isConversationEndCommand(text)) {
    behavior.endConversationHold()
    state.send("status", { text: "Okay - I'll stay quiet." })
    return
  }
  if (!trust.ok && !behavior.passiveActive && !hasWakeWord && !fromPushToTalk) {
    if (isConversationFollowup && isLikelyConversationalFollowup(text)) {
      console.log(`[STT] accepted short conversational follow-up (${trust.reason}, ${trust.score.toFixed(2)}): "${text}"`)
    } else {
      console.log(`[STT] Low confidence gate (${trust.reason}, ${trust.score.toFixed(2)}): "${text}"`)
      if (behavior.isConversationHoldActive) {
        maybeSurfaceLowConfidence(state, text, deps)
      }
      return
    }
  }

  console.log(`[STT] "${text}" [filter=${behavior.attentionFilter} ptt=${fromPushToTalk} passive=${behavior.passiveActive} hold=${behavior.isConversationHoldActive} trust=${trust.score.toFixed(2)}]`)
  pushSignal({
    type: "audio_transcript",
    value: text,
    timestamp: Date.now(),
    source: behavior.passiveActive ? "passive_audio" : "voice_stt",
  })

  if (behavior.passiveActive) {
    behavior.addToPassiveBuffer(text)
    if (behavior.isPassiveExpired()) {
      const { goal, transcript } = behavior.stopPassiveListen()
      const prompt = `Passive listen complete. Goal: "${goal}"\n\nTranscript:\n${transcript}\n\nAnalyze this for the stated goal.`
      deps.handleUserMessage(state, prompt, { source: "passive_audio" }).catch(console.error)
    }
    return
  }

  if (!fromPushToTalk && !behavior.shouldProcessTranscription(text)) {
    if (trust.ok && behavior.isSafeLocalVoiceCommand(text)) {
      console.log(`[STT] accepted safe local command without wake word: "${text}"`)
    } else {
      console.log(`[STT] filtered out (mode=${behavior.attentionFilter})`)
      return
    }
  }

  const userText = earlyUserText
  const selfControl = parseQuickAction(userText)
  if (selfControl && ["set_silence", "snooze", "set_attention_filter"].includes(selfControl.toolName)) {
    behavior.startConversationHold(30, "voice self-control")
    deps.handleUserMessage(state, userText, { source: "voice", conversationFollowup: false }).catch(console.error)
    return
  }
  if (isBusyStopCommand(userText) && state.isBusy) {
    deps.stopCurrentRun(state)
    state.send("status", { text: "Stopped." })
    return
  }
  behavior.startConversationHold(90, fromPushToTalk ? "push-to-talk" : hasWakeWord ? "wake-word conversation" : "voice follow-up")
  deps.handleUserMessage(state, userText, { source: "voice", conversationFollowup: isConversationFollowup }).catch(console.error)
}

function handleLowConfidence<S extends VoiceControllerState>(
  state: S,
  text: string,
  deps: VoiceControllerDeps<S>
): void {
  const shouldSurface = shouldSurfaceLowConfidence(state, text)
  console.log(`[STT] Low confidence: "${text}" [filter=${behavior.attentionFilter} ptt=${isPushToTalkActive(state)} surface=${shouldSurface}]`)
  if (shouldSurface) {
    maybeSurfaceLowConfidence(state, text, deps)
  }
}

function shouldSurfaceVoiceActivity(state: VoiceControllerState, partial = ""): boolean {
  return isPushToTalkActive(state) ||
    behavior.attentionFilter === "all" ||
    behavior.passiveActive ||
    behavior.isConversationHoldActive ||
    behavior.hasTriggerWord(partial)
}

function shouldSurfaceLowConfidence(state: VoiceControllerState, text: string): boolean {
  return isPushToTalkActive(state) || behavior.hasTriggerWord(text) || behavior.isConversationHoldActive
}

function surfaceVoiceActivity(state: VoiceControllerState, text: string): void {
  const now = Date.now()
  if (now - (state.lastVoiceActivityAt ?? 0) < 1_200) return
  state.lastVoiceActivityAt = now
  state.send("status", { text })
  state.send("proactive_surface", { text: "", requiresConfirmation: false, _showOverlay: true })
}

function isLikelyConversationalFollowup(text: string): boolean {
  const cleaned = text.toLowerCase().replace(/[^\w\s']/g, " ").replace(/\s+/g, " ").trim()
  if (!cleaned) return false
  if (/^(?:thanks? for watching|subscribe|you)$/.test(cleaned)) return false
  if (/^(?:yeah|yes|yep|no|nah|why|how|continue|go on|okay|ok|right|exactly|true|same)$/.test(cleaned)) return true
  if (/\b(?:tell me more|what do you mean|say more|keep going|explain|why is that|how so|i mean|i meant|what about|and then|so what|wait)\b/.test(cleaned)) return true
  return cleaned.split(/\s+/).length >= 3 && cleaned.length <= 90
}

function isImmediateVoiceControl(text: string): boolean {
  const action = parseQuickAction(text)
  return Boolean(action && [
    "set_silence",
    "snooze",
    "set_attention_filter",
    "set_volume",
    "get_volume",
    "media_play_pause",
    "media_next",
    "media_prev",
    "system_info",
    "get_wifi",
    "list_processes",
    "get_installed_apps",
  ].includes(action.toolName))
}

function isBusyStopCommand(text: string): boolean {
  return /^(?:stop|cancel|pause|abort|stop working|cancel that|stop that|never mind|nevermind)$/i.test(text.trim())
}

function maybeSurfaceLowConfidence<S extends VoiceControllerState>(
  state: S,
  text: string,
  deps: VoiceControllerDeps<S>
): void {
  const now = Date.now()
  if (now - state.lastLowConfidenceAt < 10_000) return
  state.lastLowConfidenceAt = now
  state.send("status", { text: "Didn't catch that - say it again?" })
  const surfaceText = "Didn't catch that clearly - could you repeat?"
  state.send("proactive_surface", {
    text: surfaceText,
    requiresConfirmation: false,
    _showOverlay: true,
  })
  deps.speakIfEnabled(state, surfaceText)
}
