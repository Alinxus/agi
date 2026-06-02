import OpenAI from "openai"
import type { Message, ChatOptions, MessageContentPart } from "../../../protocol/types.js"
import type { ModelProvider, ProviderChunk } from "./index.js"

type OAIContentPart =
  | OpenAI.Chat.ChatCompletionContentPartText
  | OpenAI.Chat.ChatCompletionContentPartImage

function toOpenAIContent(
  content: string | MessageContentPart[]
): string | OAIContentPart[] {
  if (typeof content === "string") return content
  return content.map((part): OAIContentPart => {
    if (part.type === "text") return { type: "text", text: part.text }
    return {
      type: "image_url",
      image_url: { url: `data:${part.mediaType};base64,${part.data}`, detail: "high" },
    }
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function jitteredBackoff(attempt: number): number {
  const base = Math.min(1000 * Math.pow(2, attempt), 30_000)
  return base + Math.random() * 1000
}

function isRetryable(err: unknown): boolean {
  if (isHardQuotaError(err)) return false
  if (err instanceof OpenAI.RateLimitError) return true
  if (err instanceof OpenAI.InternalServerError) return true
  if (err instanceof OpenAI.APIConnectionError) return true
  return false
}

function isHardQuotaError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const msg = err.message.toLowerCase()
  return msg.includes("monthly_input_token_limit_reached") ||
    msg.includes("monthly_output_token_limit_reached") ||
    msg.includes("monthly_model_credit_limit_reached") ||
    msg.includes("daily_request_limit_reached") ||
    msg.includes("monthly_voice_char_limit_reached") ||
    msg.includes("daily_voice_request_limit_reached")
}

export class OpenAIProvider implements ModelProvider {
  private client: OpenAI
  private readonly stripPrefix: string | undefined
  private readonly isOpenAIEndpoint: boolean

  constructor(apiKey: string, baseURL?: string, options: { stripPrefix?: string | undefined; defaultHeaders?: Record<string, string> } = {}) {
    this.client = new OpenAI({
      apiKey,
      ...(baseURL ? { baseURL } : {}),
      ...(options.defaultHeaders ? { defaultHeaders: options.defaultHeaders } : {}),
    })
    this.stripPrefix = options.stripPrefix
    this.isOpenAIEndpoint = !baseURL
  }

  async *chat(messages: Message[], opts: ChatOptions): AsyncGenerator<ProviderChunk> {
    let model = opts.model
    if (this.stripPrefix && model.startsWith(this.stripPrefix)) model = model.slice(this.stripPrefix.length)
    if (model.startsWith("ollama/")) model = model.slice(7)

    const tools = opts.tools?.map((t: import("../../../protocol/types.js").ToolDefinition) => ({
      type: "function" as const,
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }))

    const openaiMessages: OpenAI.ChatCompletionMessageParam[] = []
    if (opts.systemPrompt) {
      openaiMessages.push({ role: "system", content: opts.systemPrompt })
    }
    for (const m of messages) {
      if (m.role === "system") continue
      openaiMessages.push({
        role: m.role as "user" | "assistant",
        content: toOpenAIContent(m.content) as string,
      })
    }

    const tokenParam = this.isOpenAIEndpoint
      ? { max_completion_tokens: opts.maxTokens ?? 4096 }
      : { max_tokens: opts.maxTokens ?? 4096 }

    const requestParams = {
      model,
      ...tokenParam,
      temperature: opts.temperature ?? 1,
      messages: openaiMessages,
      ...(tools && tools.length > 0 ? { tools, tool_choice: "auto" as const } : {}),
      stream: true as const,
    }

    const MAX_RETRIES = 4

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        const stream = this.client.beta.chat.completions.stream(requestParams)

        const pendingToolCalls = new Map<number, { id: string; name: string; args: string }>()

        for await (const chunk of stream) {
          const choice = chunk.choices[0]
          if (!choice) continue

          const delta = choice.delta
          if (delta.content) yield { type: "text", delta: delta.content }

          if (delta.tool_calls) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index
              if (!pendingToolCalls.has(idx)) {
                pendingToolCalls.set(idx, { id: tc.id ?? "", name: tc.function?.name ?? "", args: "" })
              }
              const existing = pendingToolCalls.get(idx)!
              if (tc.function?.arguments) existing.args += tc.function.arguments
              if (tc.id) existing.id = tc.id
              if (tc.function?.name) existing.name = tc.function.name
            }
          }

          if (choice.finish_reason) {
            for (const [, tc] of pendingToolCalls) {
              let parsed: Record<string, unknown> = {}
              try { parsed = JSON.parse(tc.args) as Record<string, unknown> } catch { }
              yield { type: "tool_call", id: tc.id, name: tc.name, input: parsed }
            }
            pendingToolCalls.clear()
            yield { type: "stop", stopReason: choice.finish_reason }
          }
        }

        return  // success

      } catch (err) {
        if (isRetryable(err) && attempt < MAX_RETRIES - 1) {
          const delay = jitteredBackoff(attempt)
          console.warn(`[openai] Retryable error (attempt ${attempt + 1}/${MAX_RETRIES}), retrying in ${Math.round(delay)}ms:`, (err as Error).message)
          await sleep(delay)
          continue
        }
        throw err
      }
    }
  }
}
