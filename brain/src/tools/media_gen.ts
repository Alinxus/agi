// Media generation tools - image, video, and text-to-speech.
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { homedir } from "os"
import { join } from "path"
import { existsSync, mkdirSync, writeFileSync } from "fs"

const MEDIA_DIR = join(homedir(), ".marrow", "media")
function ensureMediaDir(): void { if (!existsSync(MEDIA_DIR)) mkdirSync(MEDIA_DIR, { recursive: true }) }

export const mediaGenToolDefinitions: ToolDefinition[] = [
  { name: "image_generate", description: "Generate an image from a text prompt. Returns a file path to the saved image.", parameters: { type: "object", properties: { prompt: { type: "string", description: "Image description" }, size: { type: "string", description: "Image size (e.g. 1024x1024)" } }, required: ["prompt"] } },
  { name: "text_to_speech", description: "Convert text to speech audio. Returns a file path to the saved audio file.", parameters: { type: "object", properties: { text: { type: "string", description: "Text to speak" }, voice: { type: "string", description: "Voice name (default: system default)" } }, required: ["text"] } },
]

export async function executeMediaGenTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  ensureMediaDir()

  if (name === "image_generate") {
    const prompt = input["prompt"] as string
    if (!prompt) return { success: false, error: "image_generate requires a prompt" }
    const openaiKey = process.env.OPENAI_API_KEY
    if (!openaiKey) return { success: false, error: "OPENAI_API_KEY not set for image generation" }
    try {
      const { default: OpenAI } = await import("openai")
      const client = new OpenAI({ apiKey: openaiKey })
      const size = (input["size"] as string) ?? "1024x1024"
      const res = await client.images.generate({ model: "dall-e-3", prompt, size: size as "1024x1024" | "1792x1024" | "1024x1792", n: 1 })
      const url = res.data?.[0]?.url
      if (!url) return { success: false, error: "No image URL returned" }
      const imgRes = await fetch(url)
      const buf = Buffer.from(await imgRes.arrayBuffer())
      const filename = "image_" + Date.now() + ".png"
      const filepath = join(MEDIA_DIR, filename)
      writeFileSync(filepath, buf)
      return { success: true, data: { path: filepath, prompt } }
    } catch (e) { return { success: false, error: String(e) } }
  }

  if (name === "text_to_speech") {
    const text = input["text"] as string
    if (!text) return { success: false, error: "text_to_speech requires text" }
    const openaiKey = process.env.OPENAI_API_KEY
    if (!openaiKey) return { success: false, error: "OPENAI_API_KEY not set for TTS" }
    try {
      const { default: OpenAI } = await import("openai")
      const client = new OpenAI({ apiKey: openaiKey })
      const voice = (input["voice"] as string) ?? "alloy"
      const res = await client.audio.speech.create({ model: "tts-1", voice: voice as "alloy" | "echo" | "fable" | "onyx" | "nova" | "shimmer", input: text })
      const buf = Buffer.from(await res.arrayBuffer())
      const filename = "tts_" + Date.now() + ".mp3"
      const filepath = join(MEDIA_DIR, filename)
      writeFileSync(filepath, buf)
      return { success: true, data: { path: filepath, text: text.slice(0, 100) } }
    } catch (e) { return { success: false, error: String(e) } }
  }

  return { success: false, error: "Unknown media gen tool: " + name }
}
