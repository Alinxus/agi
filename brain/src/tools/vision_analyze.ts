// Vision analyze — analyze image files, URLs, or video frames with a vision model.
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { existsSync, readFileSync } from "fs"
import { extname } from "path"

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"])
const VIDEO_EXTS = new Set([".mp4", ".mov", ".avi", ".mkv", ".webm"])
const MAX_BYTES = 20 * 1024 * 1024  // 20MB

export const visionAnalyzeToolDefinitions: ToolDefinition[] = [
  {
    name: "vision_analyze",
    description: "Analyze an image file or URL using a vision model. Can answer questions about image content, extract text, describe what's in the image, compare layouts, etc. Supports PNG, JPEG, WebP, GIF.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Local file path or public URL of the image" },
        question: { type: "string", description: "What to analyze or extract from the image. Default: describe the image." },
        model: { type: "string", description: "Model to use (default: auto-select best available vision model)" },
      },
      required: ["path"],
    },
  },
  {
    name: "video_analyze",
    description: "Analyze a video file by sampling key frames and describing what's happening. Works with MP4, MOV, AVI, MKV. Requires ffmpeg for frame extraction.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Local file path of the video" },
        question: { type: "string", description: "What to analyze in the video. Default: describe what happens." },
        frames: { type: "number", description: "Number of frames to sample (default: 6, max: 12)" },
      },
      required: ["path"],
    },
  },
]

async function encodeImage(pathOrUrl: string): Promise<{ data: string; mediaType: string; source: "file" | "url" } | null> {
  if (pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")) {
    try {
      const res = await fetch(pathOrUrl, { signal: AbortSignal.timeout(15_000) })
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > MAX_BYTES) return null
      const ct = res.headers.get("content-type") ?? "image/jpeg"
      const mediaType = ct.split(";")[0]?.trim() ?? "image/jpeg"
      return { data: buf.toString("base64"), mediaType, source: "url" }
    } catch { return null }
  }
  if (!existsSync(pathOrUrl)) return null
  const ext = extname(pathOrUrl).toLowerCase()
  if (!IMAGE_EXTS.has(ext)) return null
  const buf = readFileSync(pathOrUrl)
  if (buf.length > MAX_BYTES) return null
  const mimeMap: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" }
  return { data: buf.toString("base64"), mediaType: mimeMap[ext] ?? "image/jpeg", source: "file" }
}

async function analyzeWithProvider(imageBase64: string, mediaType: string, question: string, model: string): Promise<string> {
  const { getProvider } = await import("../providers/index.js")
  const provider = getProvider(model)
  let result = ""
  for await (const chunk of provider.chat(
    [{ role: "user", content: [{ type: "image", data: imageBase64, mediaType: mediaType as "image/png" | "image/jpeg" | "image/webp" }, { type: "text", text: question }] }],
    { model, maxTokens: 2048 }
  )) {
    if (chunk.type === "text") result += chunk.delta
  }
  return result
}

export async function executeVisionAnalyzeTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  if (name === "vision_analyze") {
    const pathOrUrl = input["path"] as string
    if (!pathOrUrl) return { success: false, error: "vision_analyze requires 'path'" }
    const question = (input["question"] as string) ?? "Describe this image in detail."
    const encoded = await encodeImage(pathOrUrl)
    if (!encoded) return { success: false, error: "Could not load image from: " + pathOrUrl }
    const model = (input["model"] as string) ?? (process.env.OPENAI_API_KEY ? "gpt-4o" : "claude-opus-4-20250514")
    try {
      const analysis = await analyzeWithProvider(encoded.data, encoded.mediaType, question, model)
      return { success: true, data: { path: pathOrUrl, analysis, model } }
    } catch (e) { return { success: false, error: "Vision analysis failed: " + String(e) } }
  }

  if (name === "video_analyze") {
    const filePath = input["path"] as string
    if (!filePath) return { success: false, error: "video_analyze requires 'path'" }
    if (!existsSync(filePath)) return { success: false, error: "File not found: " + filePath }
    const ext = extname(filePath).toLowerCase()
    if (!VIDEO_EXTS.has(ext)) return { success: false, error: "Unsupported video format: " + ext }
    const numFrames = Math.min(12, (input["frames"] as number) ?? 6)
    const question = (input["question"] as string) ?? "Describe what is happening in this video."

    // Extract frames with ffmpeg
    const { execSync } = await import("child_process")
    const { tmpdir } = await import("os")
    const { join } = await import("path")
    const tmpDir = join(tmpdir(), "marrow_video_" + Date.now())
    try {
      const { mkdirSync } = await import("fs")
      mkdirSync(tmpDir, { recursive: true })
      execSync('ffmpeg -i "' + filePath + '" -vf "select=not(mod(n\,' + Math.floor(30 / numFrames) + '))" -vsync vfr -frames:v ' + numFrames + ' "' + tmpDir + '/frame%03d.jpg" -y -loglevel error', { timeout: 60_000 })
    } catch {
      return { success: false, error: "ffmpeg not available or failed. Install ffmpeg to analyze videos." }
    }

    const { readdirSync, rmSync } = await import("fs")
    const frames = readdirSync(tmpDir).filter((f: string) => f.endsWith(".jpg")).sort()
    if (frames.length === 0) { rmSync(tmpDir, { recursive: true }); return { success: false, error: "No frames extracted from video" } }

    const frameData: Array<{ type: "image"; data: string; mediaType: "image/jpeg" }> = []
    for (const frame of frames) {
      const buf = readFileSync(join(tmpDir, frame))
      frameData.push({ type: "image" as const, data: buf.toString("base64"), mediaType: "image/jpeg" as const })
    }
    rmSync(tmpDir, { recursive: true })

    const model = (input["model"] as string) ?? (process.env.OPENAI_API_KEY ? "gpt-4o" : "claude-opus-4-20250514")
    const { getProvider } = await import("../providers/index.js")
    const provider = getProvider(model)
    let result = ""
    const content = [...frameData, { type: "text" as const, text: question + " (These are " + frameData.length + " sampled frames from the video)" }]
    for await (const chunk of provider.chat([{ role: "user", content }], { model, maxTokens: 2048 })) {
      if (chunk.type === "text") result += chunk.delta
    }
    return { success: true, data: { path: filePath, frames_analyzed: frameData.length, analysis: result, model } }
  }

  return { success: false, error: "Unknown vision tool: " + name }
}
