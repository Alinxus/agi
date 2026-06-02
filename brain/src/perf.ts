import { appendFileSync, mkdirSync } from "fs"
import { join } from "path"
import { homedir } from "os"
import type { Message, MessageContentPart } from "../../protocol/types.js"

const MARROW_HOME = join(homedir(), ".marrow")
const PERF_LOG = join(MARROW_HOME, "perf.log")

export const perfEnabled = /^(1|true|yes|on)$/i.test(process.env.MARROW_PERF_LOG ?? "")
export const lowPowerMode = /^(1|true|yes|on)$/i.test(process.env.MARROW_LOW_POWER ?? "")

function safeJson(value: unknown): string {
  try { return JSON.stringify(value) }
  catch { return JSON.stringify({ value: String(value) }) }
}

export function perfLog(event: string, data: Record<string, unknown> = {}): void {
  if (!perfEnabled) return
  const line = safeJson({ ts: new Date().toISOString(), event, ...data })
  try {
    mkdirSync(MARROW_HOME, { recursive: true })
    appendFileSync(PERF_LOG, line + "\n")
  } catch {
    console.log("[perf]", line)
  }
}

export function approxBytes(value: string | undefined | null): number {
  return value ? Math.ceil(value.length * 0.75) : 0
}

export function partBytes(part: MessageContentPart): number {
  return part.type === "image" ? approxBytes(part.data) : Buffer.byteLength(part.text, "utf8")
}

export function messageBytes(message: Message): number {
  if (typeof message.content === "string") return Buffer.byteLength(message.content, "utf8")
  return message.content.reduce((sum, part) => sum + partBytes(part), 0)
}

export function messagesBytes(messages: Message[]): number {
  return messages.reduce((sum, message) => sum + messageBytes(message), 0)
}

export function promptBytes(systemPrompt: string | undefined, messages: Message[]): number {
  return Buffer.byteLength(systemPrompt ?? "", "utf8") + messagesBytes(messages)
}

export function stripImageParts(messages: Message[]): Message[] {
  return messages.map((message) => {
    if (!Array.isArray(message.content)) return message
    const textParts = message.content
      .filter((part): part is Extract<MessageContentPart, { type: "text" }> => part.type === "text")
      .map((part) => part.text.trim())
      .filter(Boolean)
    const imageCount = message.content.filter((part) => part.type === "image").length
    const imageNote = imageCount > 0 ? `[${imageCount} screenshot image${imageCount === 1 ? "" : "s"} omitted from saved history]` : ""
    return {
      ...message,
      content: [...textParts, imageNote].filter(Boolean).join("\n\n") || imageNote,
    }
  })
}

