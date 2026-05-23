import Anthropic from "@anthropic-ai/sdk"
import type { Message, ChatOptions, MessageContentPart } from "../../../protocol/types.js"
import type { ModelProvider, ProviderChunk } from "./index.js"

// ── Content conversion ────────────────────────────────────────────────────────

type AnthropicContent =
  | Anthropic.TextBlockParam
  | Anthropic.ImageBlockParam

function toAnthropicContent(content: string | MessageContentPart[]): string | AnthropicContent[] {
  if (typeof content === "string") return content
  return content.map((part): AnthropicContent => {
    if (part.type === "text") return { type: "text", text: part.text }
    return {
      type: "image",
      source: { type: "base64", media_type: part.mediaType, data: part.data },
    }
  })
}

// ── Prompt caching — system_and_3 strategy ────────────────────────────────────
// Places cache_control breakpoints on:
//   1. The system prompt (as an array with cache_control on the last block)
//   2. The last 3 non-system messages
// This reduces input token cost by ~75% on multi-turn conversations.

type CacheControl = { type: "ephemeral" }
const CACHE_MARKER: CacheControl = { type: "ephemeral" }

function buildCachedSystemBlocks(systemPrompt: string): Anthropic.TextBlockParam[] {
  return [{ type: "text", text: systemPrompt, cache_control: CACHE_MARKER }]
}

function applyCacheToMessages(
  messages: Array<{ role: string; content: unknown }>
): Array<{ role: string; content: unknown }> {
  // Find indices of the last 3 non-system messages
  const nonSysIndices = messages
    .map((m, i) => ({ i, role: m.role }))
    .filter(({ role }) => role !== "system")
    .slice(-3)
    .map(({ i }) => i)

  return messages.map((m, idx) => {
    if (!nonSysIndices.includes(idx)) return m

    const content = m.content
    if (typeof content === "string") {
      return { ...m, content: [{ type: "text", text: content, cache_control: CACHE_MARKER }] }
    }
    if (Array.isArray(content) && content.length > 0) {
      const last = content[content.length - 1] as Record<string, unknown>
      const patched = [...content.slice(0, -1), { ...last, cache_control: CACHE_MARKER }]
      return { ...m, content: patched }
    }
    return m
  })
}

// ── Retry helpers ─────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function jitteredBackoff(attempt: number): number {
  const base = Math.min(1000 * Math.pow(2, attempt), 30_000)
  return base + Math.random() * 1000
}

function isRetryable(err: unknown): boolean {
  if (err instanceof Anthropic.RateLimitError) return true
  if (err instanceof Anthropic.InternalServerError) return true
  if (err instanceof Anthropic.APIConnectionError) return true
  if (err instanceof Anthropic.APIError) {
    return err.status === 529  // overloaded
  }
  return false
}

// ── Provider ──────────────────────────────────────────────────────────────────

export class AnthropicProvider implements ModelProvider {
  private client: Anthropic

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey })
  }

  async *chat(messages: Message[], opts: ChatOptions): AsyncGenerator<ProviderChunk> {
    const tools = opts.tools?.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }))

    // Build message array (skip system messages — they go in the system param)
    const rawMessages = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role as "user" | "assistant",
        content: toAnthropicContent(m.content),
      }))

    // Apply cache_control to last 3 messages
    const cachedMessages = applyCacheToMessages(rawMessages) as Anthropic.MessageParam[]

    // Extended thinking: enabled for claude-3-7 and claude-opus-4+ models
    const thinkingEnabled =
      opts.thinking != null
        ? Boolean(opts.thinking)
        : /claude-(3-7|opus-4|sonnet-4)/.test(opts.model)

    const thinkingBudget =
      typeof opts.thinking === "object" && opts.thinking?.budget
        ? opts.thinking.budget
        : 4000

    const requestParams: Anthropic.MessageCreateParamsStreaming = {
      model: opts.model,
      max_tokens: opts.maxTokens ?? (thinkingEnabled ? 16000 : 4096),
      ...(opts.systemPrompt
        ? { system: buildCachedSystemBlocks(opts.systemPrompt) }
        : {}),
      messages: cachedMessages,
      ...(tools && tools.length > 0 ? { tools } : {}),
      stream: true,
      ...(thinkingEnabled
        ? {
            thinking: { type: "enabled", budget_tokens: thinkingBudget },
            // thinking requires temperature=1
            temperature: 1,
          }
        : { temperature: opts.temperature ?? 1 }),
    }

    const MAX_RETRIES = 4

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        // Extended thinking needs the interleaved-thinking beta header
        const streamOpts = thinkingEnabled
          ? { headers: { "anthropic-beta": "interleaved-thinking-2025-05-14" } }
          : {}

        const stream = this.client.messages.stream(requestParams, streamOpts)

        let currentToolId = ""
        let currentToolName = ""
        let currentToolInput = ""
        let inThinking = false

        for await (const event of stream) {
          if (event.type === "content_block_start") {
            const block = event.content_block
            if (block.type === "tool_use") {
              currentToolId = block.id
              currentToolName = block.name
              currentToolInput = ""
              inThinking = false
            } else if (block.type === "thinking") {
              inThinking = true
            } else {
              inThinking = false
            }
          } else if (event.type === "content_block_delta") {
            if (event.delta.type === "text_delta") {
              yield { type: "text", delta: event.delta.text }
            } else if (event.delta.type === "input_json_delta") {
              currentToolInput += event.delta.partial_json
            } else if (event.delta.type === "thinking_delta" && inThinking) {
              // Yield thinking as a specially-prefixed chunk so the UI can
              // optionally render it; most UIs will strip it
              yield { type: "thinking", delta: event.delta.thinking } as ProviderChunk
            }
          } else if (event.type === "content_block_stop") {
            inThinking = false
            if (currentToolId) {
              let parsed: Record<string, unknown> = {}
              try { parsed = JSON.parse(currentToolInput) as Record<string, unknown> } catch { }
              yield { type: "tool_call", id: currentToolId, name: currentToolName, input: parsed }
              currentToolId = ""
              currentToolName = ""
              currentToolInput = ""
            }
          } else if (event.type === "message_stop") {
            const msg = await stream.finalMessage()
            yield { type: "stop", stopReason: msg.stop_reason ?? "end_turn" }
          }
        }

        return  // success — exit retry loop

      } catch (err) {
        if (isRetryable(err) && attempt < MAX_RETRIES - 1) {
          const delay = jitteredBackoff(attempt)
          console.warn(`[anthropic] Retryable error (attempt ${attempt + 1}/${MAX_RETRIES}), retrying in ${Math.round(delay)}ms:`, (err as Error).message)
          await sleep(delay)
          continue
        }
        throw err
      }
    }
  }
}
