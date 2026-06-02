// Text-to-speech.
// Primary: Deepgram Aura-2 (if DEEPGRAM_TTS=1 and DEEPGRAM_API_KEY set)
// Fallback: OpenAI TTS-1
// Both return base64-encoded MP3.

import { config } from "../config.js"

export interface TTSResult {
  audioBase64: string
  format: "mp3"
}

const HOSTED_VOICE_COOLDOWN_MS = 15 * 60_000
let hostedVoiceUnavailableUntil = 0

function splitSentences(text: string): string[] {
  const raw = text.match(/[^.!?\n]+[.!?\n]+/g) ?? [text]
  const chunks: string[] = []
  let cur = ""
  for (const s of raw) {
    if (cur.length + s.length > 220 && cur.length > 0) { chunks.push(cur.trim()); cur = s }
    else cur += s
  }
  if (cur.trim()) chunks.push(cur.trim())
  return chunks.filter(Boolean)
}

// Stream TTS sentence-by-sentence — fires all requests in parallel, yields in order.
// Stops quietly when hosted voice is not available instead of surfacing setup errors to users.
export async function* synthesizeStream(text: string): AsyncGenerator<TTSResult> {
  const sentences = splitSentences(text)
  for (const sentence of sentences) {
    try {
      yield await synthesize(sentence)
    } catch (err) {
      if (isNoTtsAvailable(err)) {
        console.warn("[TTS] Hosted voice is unavailable; skipping speech output.")
        return
      }
      throw err
    }
  }
}

export async function synthesize(text: string): Promise<TTSResult> {
  if (config.deepgramTtsEnabled && config.deepgramUseCloud && hasMarrowCloudDeviceSession()) {
    if (Date.now() < hostedVoiceUnavailableUntil) throw new Error("No TTS provider configured")
    try {
      return await synthesizeDeepgramCloud(text)
    } catch (err) {
      if (!isHostedVoiceUnavailable(err)) throw err
      hostedVoiceUnavailableUntil = Date.now() + HOSTED_VOICE_COOLDOWN_MS
      console.warn(`[TTS] Cloud voice unavailable; speech paused: ${(err as Error).message}`)
      throw new Error("No TTS provider configured")
    }
  }
  if (config.deepgramTtsEnabled && config.deepgramApiKey && !config.deepgramUseCloud) {
    try {
      return await synthesizeDeepgram(text)
    } catch (err) {
      console.warn(`[TTS] Deepgram voice failed: ${(err as Error).message}`)
      throw new Error("No TTS provider configured")
    }
  }
  if (config.openaiApiKey && !config.deepgramUseCloud) {
    return synthesizeOpenAI(text)
  }
  throw new Error("No TTS provider configured")
}

function hasMarrowCloudDeviceSession(): boolean {
  return !!(config.marrowCloudToken && config.marrowCloudDeviceSecret)
}

function isNoTtsAvailable(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const msg = err.message.toLowerCase()
  return msg.includes("no tts provider configured") || isHostedVoiceUnavailable(err)
}

function isHostedVoiceUnavailable(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const msg = err.message.toLowerCase()
  return msg.includes("hosted_provider_not_enabled") ||
    msg.includes("deepgram_not_configured") ||
    msg.includes("402")
}

async function synthesizeDeepgramCloud(text: string): Promise<TTSResult> {
  const url = new URL(`${config.marrowCloudApiUrl.replace(/\/$/, "")}/v1/proxy/deepgram/speak`)
  url.searchParams.set("model", config.deepgramTtsModel)
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.marrowCloudToken}`,
      "Content-Type": "application/json",
      ...(config.marrowCloudDeviceSecret ? { "x-marrow-device-secret": config.marrowCloudDeviceSecret } : {}),
    },
    body: JSON.stringify({ text }),
  })
  if (!res.ok) {
    const body = await res.text()
    throw new Error(`Marrow Cloud Deepgram TTS ${res.status}: ${body}`)
  }
  const arrayBuffer = await res.arrayBuffer()
  return { audioBase64: Buffer.from(arrayBuffer).toString("base64"), format: "mp3" }
}

async function synthesizeDeepgram(text: string): Promise<TTSResult> {
  const res = await fetch(
    `https://api.deepgram.com/v1/speak?model=${config.deepgramTtsModel}`,
    {
      method: "POST",
      headers: {
        Authorization: `Token ${config.deepgramApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text }),
    }
  )
  if (!res.ok) {
    const body = await res.text()
    throw new Error(`Deepgram TTS ${res.status}: ${body}`)
  }
  const arrayBuffer = await res.arrayBuffer()
  return { audioBase64: Buffer.from(arrayBuffer).toString("base64"), format: "mp3" }
}

async function synthesizeOpenAI(text: string): Promise<TTSResult> {
  const res = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.openaiApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "tts-1",
      input: text,
      voice: "alloy",
      response_format: "mp3",
    }),
  })
  if (!res.ok) {
    const body = await res.text()
    throw new Error(`OpenAI TTS ${res.status}: ${body}`)
  }
  const arrayBuffer = await res.arrayBuffer()
  return { audioBase64: Buffer.from(arrayBuffer).toString("base64"), format: "mp3" }
}
