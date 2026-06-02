// Real-time STT via Deepgram WebSocket streaming.
// Sends 24kHz PCM16 mono audio, receives live transcripts with VAD.
// Falls back to OpenAI Whisper batch transcription if no Deepgram key.

import WebSocket from "ws"
import { config } from "../config.js"

export type TranscriptEvent =
  | { type: "speech_started" }
  | { type: "speech_stopped" }
  | { type: "delta"; text: string }
  | { type: "final"; text: string }
  | { type: "low_confidence"; text: string }   // transcribed but too short/garbled to act on
  | { type: "error"; message: string }

export type TranscriptHandler = (evt: TranscriptEvent) => void

export interface TranscriptTrust {
  ok: boolean
  reason: string
  score: number
}

const COMMON_WHISPER_HALLUCINATIONS = [
  /^thanks? for watching[.!]?$/i,
  /^thank you[.!]?$/i,
  /^subscribe[.!]?$/i,
  /^bye[.!]?$/i,
  /^you[.!]?$/i,
  /^\[[^\]]+\]$/i,
  /^\([^)]*\)$/i,
]

export function assessTranscriptTrust(text: string, audioSecs = 0): TranscriptTrust {
  const cleaned = text.replace(/\s+/g, " ").trim()
  if (!cleaned) return { ok: false, reason: "empty transcript", score: 0 }
  if (COMMON_WHISPER_HALLUCINATIONS.some((rx) => rx.test(cleaned))) {
    return { ok: false, reason: "common whisper hallucination", score: 0.08 }
  }

  const words = cleaned.split(/\s+/).filter(Boolean)
  const realWords = words.filter((w) => /[a-z0-9]/i.test(w) && w.replace(/[^a-z0-9]/gi, "").length > 1)
  const hasWake = /\b(?:hey\s+)?marrow\b/i.test(cleaned)
  const hasCommandVerb = /\b(?:open|close|stop|start|run|search|send|write|draft|summarize|explain|fix|remember|listen|mute|snooze|help)\b/i.test(cleaned)

  let score = 0.25
  score += Math.min(0.35, realWords.length * 0.07)
  if (audioSecs >= 1.0) score += 0.15
  if (audioSecs >= 2.0) score += 0.1
  if (hasWake) score += 0.25
  if (hasCommandVerb) score += 0.15
  if (cleaned.length < 8) score -= 0.25
  if (realWords.length < 3 && !hasWake && !hasCommandVerb) score -= 0.22
  score = Math.max(0, Math.min(1, score))

  if (hasWake && realWords.length >= 1) return { ok: true, reason: "wake word present", score }
  if (realWords.length < 3 && !hasCommandVerb) return { ok: false, reason: "too few real words", score }
  if (audioSecs > 0 && audioSecs < 1.0 && realWords.length < 5) return { ok: false, reason: "short low-evidence audio", score }
  if (score < 0.52) return { ok: false, reason: "low transcript confidence", score }
  return { ok: true, reason: "trusted transcript", score }
}

// ── Deepgram live streaming STT ───────────────────────────────────────────────

export class RealtimeSTT {
  private ws: WebSocket | null = null
  private handler: TranscriptHandler
  private closed = false
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null
  private pendingFinalTranscript = ""
  private pendingFinalTimer: ReturnType<typeof setTimeout> | null = null

  constructor(handler: TranscriptHandler) {
    this.handler = handler
  }

  async connect(): Promise<void> {
    if (!config.deepgramApiKey && !(config.deepgramUseCloud && hasMarrowCloudDeviceSession())) {
      throw new Error("DEEPGRAM_API_KEY not set — cannot start STT")
    }
    return this._connect()
  }

  private async _connect(): Promise<void> {
    const useCloud = config.deepgramUseCloud && hasMarrowCloudDeviceSession()
    const authHeader = useCloud
      ? `Bearer ${config.marrowCloudToken}`
      : `Token ${config.deepgramApiKey}`
    return new Promise((resolve, reject) => {
      const params = new URLSearchParams({
        model: config.deepgramModel,
        language: "en",
        smart_format: "true",
        interim_results: "true",
        endpointing: "300",
        utterance_end_ms: "1000",
        vad_events: "true",
        encoding: "linear16",
        sample_rate: "24000",
        channels: "1",
        mip_opt_out: "true",
      })

      const endpoint = useCloud
        ? `${config.marrowCloudApiUrl.replace(/^http/, "ws").replace(/\/$/, "")}/v1/proxy/deepgram/listen?${params.toString()}`
        : `wss://api.deepgram.com/v1/listen?${params.toString()}`
      const ws = new WebSocket(
        endpoint,
        {
          headers: {
            Authorization: authHeader,
            ...(useCloud && config.marrowCloudDeviceSecret ? { "x-marrow-device-secret": config.marrowCloudDeviceSecret } : {}),
          },
        }
      )

      this.ws = ws

      ws.once("open", () => {
        // Keepalive every 8s — Deepgram closes idle connections after ~10s
        this.keepaliveTimer = setInterval(() => {
          if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({ type: "KeepAlive" }))
          }
        }, 8000)
        resolve()
      })

      ws.once("error", (err) => {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
          reject(err)
        }
      })

      ws.on("close", () => {
        if (this.keepaliveTimer) {
          clearInterval(this.keepaliveTimer)
          this.keepaliveTimer = null
        }
        if (!this.closed) {
          this.reconnectTimer = setTimeout(() => {
            if (!this.closed) this._connect().catch(() => {})
          }, 2000)
        }
      })

      ws.on("message", (raw: Buffer | string) => {
        try {
          const msg = JSON.parse(raw.toString()) as Record<string, unknown>
          this._handle(msg)
        } catch {
          // ignore parse errors
        }
      })
    })
  }

  private _handle(msg: Record<string, unknown>): void {
    const type = msg["type"] as string | undefined

    // VAD speech events
    if (type === "SpeechStarted") {
      this.clearPendingFinal()
      this.handler({ type: "speech_started" })
      return
    }
    if (type === "UtteranceEnd") {
      this.handler({ type: "speech_stopped" })
      this.flushPendingFinal()
      return
    }

    // Transcript result
    if (type === "Results") {
      const channel = msg["channel"] as Record<string, unknown> | undefined
      const alts = channel?.["alternatives"] as Array<Record<string, unknown>> | undefined
      const transcript = (alts?.[0]?.["transcript"] as string | undefined) ?? ""
      if (!transcript.trim()) return

      const isFinal = !!(msg["is_final"])
      const speechFinal = !!(msg["speech_final"])

      if (speechFinal) {
        const finalText = mergeTranscripts(this.pendingFinalTranscript, transcript)
        this.clearPendingFinal()
        this.handler({ type: "final", text: finalText })
      } else if (isFinal) {
        this.pendingFinalTranscript = mergeTranscripts(this.pendingFinalTranscript, transcript)
        this.armPendingFinalFlush()
        this.handler({ type: "delta", text: transcript })
      } else {
        this.handler({ type: "delta", text: transcript })
      }
      return
    }

    if (type === "Error") {
      const message = (msg["message"] as string | undefined) ?? "Deepgram STT error"
      this.handler({ type: "error", message })
    }
  }

  // Send raw PCM16 audio (24kHz, 16-bit, mono) as binary frame
  sendAudio(pcm: Buffer): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(pcm)
    }
  }

  close(): void {
    this.closed = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer)
    this.clearPendingFinal()
    try { this.ws?.close() } catch { /* ignore */ }
    this.ws = null
  }

  private armPendingFinalFlush(): void {
    if (this.pendingFinalTimer) clearTimeout(this.pendingFinalTimer)
    this.pendingFinalTimer = setTimeout(() => this.flushPendingFinal(), 1200)
  }

  private flushPendingFinal(): void {
    const text = this.pendingFinalTranscript.trim()
    this.clearPendingFinal()
    if (text) this.handler({ type: "final", text })
  }

  private clearPendingFinal(): void {
    this.pendingFinalTranscript = ""
    if (this.pendingFinalTimer) {
      clearTimeout(this.pendingFinalTimer)
      this.pendingFinalTimer = null
    }
  }
}

function mergeTranscripts(left: string, right: string): string {
  const a = left.replace(/\s+/g, " ").trim()
  const b = right.replace(/\s+/g, " ").trim()
  if (!a) return b
  if (!b) return a
  if (b.startsWith(a)) return b
  if (a.endsWith(b)) return a
  return `${a} ${b}`
}

// ── Whisper real-time-ish STT (VAD-based, OpenAI key only) ───────────────────
// Accumulates PCM16 audio, detects speech via RMS, sends to Whisper when silence hits.

function computeRms(pcm: Buffer): number {
  if (pcm.length < 2) return 0
  let sum = 0
  for (let i = 0; i < pcm.length - 1; i += 2) {
    const s = pcm.readInt16LE(i) / 32768
    sum += s * s
  }
  return Math.sqrt(sum / (pcm.length / 2))
}

const SPEECH_RMS   = 0.015   // above this = speech
const SILENCE_RMS  = 0.008   // below this = silence
const SILENCE_MS   = 700     // silence this long → flush

export class WhisperRealtimeSTT {
  private handler: TranscriptHandler
  private chunks: Buffer[] = []
  private speechActive = false
  private silenceTimer: ReturnType<typeof setTimeout> | null = null
  closed = false

  constructor(handler: TranscriptHandler) { this.handler = handler }

  async connect(): Promise<void> {
    if (!config.openaiApiKey) throw new Error("OPENAI_API_KEY not set — cannot start Whisper STT")
    console.log("[STT] Using Whisper VAD fallback (no Deepgram key)")
  }

  sendAudio(pcm: Buffer): void {
    if (this.closed) return
    const rms = computeRms(pcm)

    if (rms > SPEECH_RMS) {
      if (!this.speechActive) {
        this.speechActive = true
        this.handler({ type: "speech_started" })
      }
      this.chunks.push(pcm)
      if (this.silenceTimer) { clearTimeout(this.silenceTimer); this.silenceTimer = null }
    } else if (this.speechActive) {
      this.chunks.push(pcm) // include trailing silence for natural boundary
      if (!this.silenceTimer) {
        this.silenceTimer = setTimeout(() => this.flush(), SILENCE_MS)
      }
    }
  }

  private async flush(): Promise<void> {
    this.silenceTimer = null
    this.speechActive = false
    if (this.chunks.length === 0) return
    const pcm = Buffer.concat(this.chunks)
    this.chunks = []
    this.handler({ type: "speech_stopped" })

    // Minimum 0.5s of audio to avoid Whisper noise transcriptions
    if (pcm.length < 24000) return

    try {
      const wav  = buildWav(pcm, 24000)
      const form = new FormData()
      form.append("file", new Blob([wav], { type: "audio/wav" }), "audio.wav")
      form.append("model", "whisper-1")
      const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: `Bearer ${config.openaiApiKey}` },
        body: form,
      })
      if (!res.ok) {
        this.handler({ type: "error", message: `Whisper ${res.status}` })
        return
      }
      const j = (await res.json()) as { text: string }
      const text = j.text.trim()
      if (!text) return

      // Confidence gate: if transcript is very short (<3 real words) and audio was short,
      // treat as low-confidence — ask user to repeat rather than acting on noise.
      const audioSecs = pcm.length / (24000 * 2)  // 24kHz PCM16 mono
      const trust = assessTranscriptTrust(text, audioSecs)

      if (!trust.ok) {
        this.handler({ type: "low_confidence", text })
      } else {
        this.handler({ type: "final", text })
      }
    } catch (err) {
      this.handler({ type: "error", message: String(err) })
    }
  }

  close(): void {
    this.closed = true
    if (this.silenceTimer) clearTimeout(this.silenceTimer)
    this.chunks = []
  }
}

// ── Batch Whisper fallback (used for non-voice paths) ─────────────────────────

export class STTSession {
  private chunks: Buffer[] = []

  addChunk(data: Buffer): void { this.chunks.push(data) }
  reset(): void { this.chunks = [] }

  async transcribe(): Promise<{ text: string; language: string; confidence: number }> {
    if (this.chunks.length === 0) return { text: "", language: "en", confidence: 1.0 }
    const pcm = Buffer.concat(this.chunks)
    this.chunks = []
    const wav = buildWav(pcm, 24000)
    const form = new FormData()
    form.append("file", new Blob([wav], { type: "audio/wav" }), "audio.wav")
    form.append("model", "whisper-1")
    const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${config.openaiApiKey}` },
      body: form,
    })
    if (!res.ok) throw new Error(`Whisper ${res.status}: ${await res.text()}`)
    const j = (await res.json()) as { text: string; language?: string }
    return { text: j.text, language: j.language ?? "en", confidence: 1.0 }
  }
}

function buildWav(pcm: Buffer, sampleRate = 24000): Buffer {
  const sr = sampleRate, ch = 1, bps = 16
  const h = Buffer.alloc(44)
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8)
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20)
  h.writeUInt16LE(ch, 22); h.writeUInt32LE(sr, 24)
  h.writeUInt32LE((sr * ch * bps) / 8, 28); h.writeUInt16LE((ch * bps) / 8, 32)
  h.writeUInt16LE(bps, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}

function hasMarrowCloudDeviceSession(): boolean {
  return !!(config.marrowCloudToken && config.marrowCloudDeviceSecret)
}
