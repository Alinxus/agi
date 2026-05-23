// Text-to-speech.
// Primary: Deepgram Aura-2 (if DEEPGRAM_TTS=1 and DEEPGRAM_API_KEY set)
// Fallback: OpenAI TTS-1
// Both return base64-encoded MP3.

import { config } from "../config.js"

export interface TTSResult {
  audioBase64: string
  format: "mp3"
}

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
// Shell receives first audio chunk ~300ms after call instead of waiting for the full response.
export async function* synthesizeStream(text: string): AsyncGenerator<TTSResult> {
  const sentences = splitSentences(text)
  const pending = sentences.map((s) => synthesize(s))
  for (const p of pending) yield await p
}

export async function synthesize(text: string): Promise<TTSResult> {
  if (config.deepgramTtsEnabled && config.deepgramUseCloud && config.marrowCloudToken) {
    return synthesizeDeepgramCloud(text)
  }
  if (config.deepgramTtsEnabled && config.deepgramApiKey) {
    return synthesizeDeepgram(text)
  }
  if (config.openaiApiKey) {
    return synthesizeOpenAI(text)
  }
  throw new Error("No TTS provider configured — set OPENAI_API_KEY or DEEPGRAM_API_KEY + DEEPGRAM_TTS=1")
}

async function synthesizeDeepgramCloud(text: string): Promise<TTSResult> {
  const url = new URL(`${config.marrowCloudApiUrl.replace(/\/$/, "")}/v1/proxy/deepgram/speak`)
  url.searchParams.set("model", config.deepgramTtsModel)
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.marrowCloudToken}`,
      "Content-Type": "application/json",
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
