import type { Message, ChatOptions } from "../../../protocol/types.js"
import { AnthropicProvider } from "./anthropic.js"
import { OpenAIProvider } from "./openai.js"
import { config } from "../config.js"

// Provider prefixes are Marrow routing hints; stripped prefixes are not sent upstream.
const COMPAT_ROUTES: Array<{ prefix: string; baseURL: string; key: () => string; stripPrefix?: string }> = [
  { prefix: "marrow/",      baseURL: `${config.marrowCloudApiUrl.replace(/\/$/, "")}/v1/proxy/openai`, key: () => config.marrowCloudToken, stripPrefix: "marrow/" },
  { prefix: "gemini-",      baseURL: "https://generative-language.googleapis.com/v1beta/openai/", key: () => config.geminiApiKey },
  { prefix: "google/",      baseURL: "https://generative-language.googleapis.com/v1beta/openai/", key: () => config.geminiApiKey, stripPrefix: "google/" },
  { prefix: "deepseek-",    baseURL: "https://api.deepseek.com/v1",                               key: () => config.deepseekApiKey },
  { prefix: "openrouter/",  baseURL: "https://openrouter.ai/api/v1",                              key: () => config.openrouterApiKey, stripPrefix: "openrouter/" },
  { prefix: "groq/",        baseURL: "https://api.groq.com/openai/v1",                            key: () => config.groqApiKey, stripPrefix: "groq/" },
  { prefix: "mistral-",     baseURL: "https://api.mistral.ai/v1",                                 key: () => config.mistralApiKey },
  { prefix: "ollama/",      baseURL: config.ollamaBaseUrl,                                         key: () => "ollama", stripPrefix: "ollama/" },
]

export interface ModelProvider {
  chat(messages: Message[], opts: ChatOptions): AsyncGenerator<ProviderChunk>
}

export type ProviderChunk =
  | { type: "text"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "tool_call"; id: string; name: string; input: Record<string, unknown> }
  | { type: "stop"; stopReason: string }

class FallbackProvider implements ModelProvider {
  constructor(private readonly providers: ModelProvider[]) {}

  async *chat(messages: Message[], opts: ChatOptions): AsyncGenerator<ProviderChunk> {
    let lastErr: unknown
    for (let i = 0; i < this.providers.length; i++) {
      const provider = this.providers[i]
      if (!provider) continue
      let started = false
      try {
        for await (const chunk of provider.chat(messages, opts)) {
          started = true
          yield chunk
        }
        return
      } catch (err) {
        lastErr = err
        if (!started && i < this.providers.length - 1 && isFallbackError(err)) {
          console.warn(`[provider] Falling back to next provider (${(err as Error).message})`)
          continue
        }
        throw err
      }
    }
    throw lastErr
  }
}

class ModelOverrideProvider implements ModelProvider {
  constructor(private readonly provider: ModelProvider, private readonly model: string) {}

  chat(messages: Message[], opts: ChatOptions): AsyncGenerator<ProviderChunk> {
    return this.provider.chat(messages, { ...opts, model: this.model })
  }
}

class MissingProvider implements ModelProvider {
  constructor(private readonly message: string) {}

  async *chat(): AsyncGenerator<ProviderChunk> {
    throw new Error(this.message)
  }
}

function isFallbackError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const msg = err.message.toLowerCase()
  return (
    msg.includes("connection") ||
    msg.includes("network") ||
    msg.includes("timeout") ||
    msg.includes("fetch failed") ||
    msg.includes("econnrefused") ||
    msg.includes("enotfound") ||
    msg.includes("rate limit") ||
    msg.includes("429") ||
    msg.includes("402") ||
    msg.includes("500") ||
    msg.includes("502") ||
    msg.includes("503") ||
    msg.includes("504") ||
    msg.includes("quota") ||
    msg.includes("overloaded") ||
    msg.includes("529")
  )
}

export function getProvider(model: string): ModelProvider {
  if (model.startsWith("claude")) {
    if (!config.anthropicApiKey) {
      return firstAvailableProvider() ?? new MissingProvider("ANTHROPIC_API_KEY is not set and no fallback model provider is configured.")
    }
    const primary = new AnthropicProvider(config.anthropicApiKey)
    if (config.openaiApiKey) return new FallbackProvider([primary, new OpenAIProvider(config.openaiApiKey)])
    return primary
  }

  for (const route of COMPAT_ROUTES) {
    if (!model.startsWith(route.prefix)) continue
    const apiKey = route.key()
    if (apiKey === "ollama") return new OpenAIProvider("ollama", route.baseURL, { stripPrefix: route.stripPrefix })
    if (!apiKey) return firstAvailableProvider() ?? new MissingProvider(`No API key configured for model route "${route.prefix}".`)
    const primary = new OpenAIProvider(apiKey, route.baseURL, { stripPrefix: route.stripPrefix })
    if (route.prefix === "marrow/") {
      const fallback = firstAvailableProvider({ skipMarrow: true })
      return fallback ? new FallbackProvider([primary, fallback]) : primary
    }
    return primary
  }

  if (!config.openaiApiKey) {
    return firstAvailableProvider() ?? new MissingProvider(
      "No model provider configured. Sign in to Marrow Cloud, set MARROW_CLOUD_TOKEN, set OPENAI_API_KEY/ANTHROPIC_API_KEY/OPENROUTER_API_KEY/GEMINI_API_KEY/GROQ_API_KEY/DEEPSEEK_API_KEY/MISTRAL_API_KEY, or use an ollama/* model."
    )
  }

  const primary = new OpenAIProvider(config.openaiApiKey)
  if (config.anthropicApiKey) return new FallbackProvider([primary, new AnthropicProvider(config.anthropicApiKey)])
  return primary
}

function firstAvailableProvider(options: { skipMarrow?: boolean } = {}): ModelProvider | null {
  if (!options.skipMarrow && config.marrowCloudToken) {
    return new ModelOverrideProvider(
      new OpenAIProvider(config.marrowCloudToken, `${config.marrowCloudApiUrl.replace(/\/$/, "")}/v1/proxy/openai`),
      "gpt-4o-mini"
    )
  }
  if (config.anthropicApiKey) {
    return new ModelOverrideProvider(new AnthropicProvider(config.anthropicApiKey), "claude-sonnet-4-20250514")
  }
  if (config.openrouterApiKey) {
    return new ModelOverrideProvider(
      new OpenAIProvider(config.openrouterApiKey, "https://openrouter.ai/api/v1"),
      "openai/gpt-4o-mini"
    )
  }
  if (config.geminiApiKey) {
    return new ModelOverrideProvider(
      new OpenAIProvider(config.geminiApiKey, "https://generative-language.googleapis.com/v1beta/openai/"),
      "gemini-2.0-flash"
    )
  }
  if (config.groqApiKey) {
    return new ModelOverrideProvider(
      new OpenAIProvider(config.groqApiKey, "https://api.groq.com/openai/v1"),
      "llama-3.3-70b-versatile"
    )
  }
  if (config.deepseekApiKey) {
    return new ModelOverrideProvider(
      new OpenAIProvider(config.deepseekApiKey, "https://api.deepseek.com/v1"),
      "deepseek-chat"
    )
  }
  if (config.mistralApiKey) {
    return new ModelOverrideProvider(
      new OpenAIProvider(config.mistralApiKey, "https://api.mistral.ai/v1"),
      "mistral-small-latest"
    )
  }
  if (config.ollamaBaseUrl) {
    return new ModelOverrideProvider(new OpenAIProvider("ollama", config.ollamaBaseUrl), "llama3.1")
  }
  return null
}
