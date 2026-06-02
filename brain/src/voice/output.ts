import type { MarrowEvent } from "../../../protocol/types.js"
import { behavior } from "../brain/behavior.js"
import { config } from "../config.js"
import { formatAssistantTextForSpeech } from "../agent/response_text.js"
import { synthesizeStream } from "./tts.js"

export interface VoiceOutputState {
  isShell: boolean
  ttsGeneration: number
  voiceOutputUntil: number
  ws: { readyState: number; OPEN: number }
  send: (type: MarrowEvent["type"], payload: Record<string, unknown>) => void
}

let ttsChain: Promise<void> = Promise.resolve()

export function cancelSpeech(state: VoiceOutputState): void {
  state.ttsGeneration++
  state.voiceOutputUntil = 0
  state.send("tts_done", { cancelled: true })
}

export function shouldSpeakForSource(source: unknown): boolean {
  return source !== undefined
}

export function speakIfEnabled<S extends VoiceOutputState>(state: S, text: string): void {
  const cleanText = formatAssistantTextForSpeech(text)
  if (!config.voiceEnabled || !state.isShell || !cleanText) return
  const ttsRunId = ++state.ttsGeneration
  speakAsync(cleanText, state, ttsRunId)
}

export function speakProactiveIfEnabled<S extends VoiceOutputState>(state: S, text: string): void {
  if (!config.proactiveVoiceEnabled) return
  speakIfEnabled(state, text)
}

function speakAsync(text: string, state: VoiceOutputState, ttsRunId: number): void {
  if (behavior.isSilenced) {
    console.log(`[TTS] Silenced - skipping: "${text.slice(0, 40)}..."`)
    return
  }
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
