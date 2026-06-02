import type { Message, ChatOptions } from "../../../protocol/types.js"
import { AnthropicProvider } from "./anthropic.js"
import { OpenAIProvider } from "./openai.js"
import { config } from "../config.js"

const HOSTED_UNAVAILABLE_COOLDOWN_MS = 15 * 60_000
let hostedUnavailableUntil = 0
let hostedUnavailableReason = ""
let hostedAccessCheck: Promise<void> | null = null

// Provider prefixes are Marrow routing hints; stripped prefixes are not sent upstream.
const COMPAT_ROUTES: Array<{ prefix: string; baseURL: string; key: () => string; stripPrefix?: string; headers?: () => Record<string, string> }> = [
  {
    prefix: "marrow/",
    baseURL: `${config.marrowCloudApiUrl.replace(/\/$/, "")}/v1/proxy/openai`,
    key: () => config.marrowCloudToken,
    stripPrefix: "marrow/",
    headers: marrowCloudHeaders,
  },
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

export function isHostedModelUnavailable(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const msg = err.message.toLowerCase()
  return msg.includes("hosted_model_not_enabled") || msg.includes("hosted_provider_not_enabled")
}

export function noteHostedModelUnavailable(err: unknown): boolean {
  if (!isHostedModelUnavailable(err)) return false
  hostedUnavailableUntil = Date.now() + HOSTED_UNAVAILABLE_COOLDOWN_MS
  hostedUnavailableReason = err instanceof Error ? err.message : "hosted model unavailable"
  return true
}

export function clearHostedModelUnavailable(): void {
  hostedUnavailableUntil = 0
  hostedUnavailableReason = ""
}

export function hostedModelUnavailableMessage(): string {
  return hostedUnavailableReason || "Marrow Cloud hosted AI is not enabled for this account yet."
}

export function isHostedModelTemporarilyUnavailable(): boolean {
  return Date.now() < hostedUnavailableUntil
}

export async function refreshMarrowCloudAccess(): Promise<void> {
  if (!hasMarrowCloudDeviceSession()) {
    if (config.marrowCloudToken) {
      console.warn("[provider] Marrow Cloud token is missing its device secret; refresh sign-in from Settings.")
    }
    return
  }
  if (hostedAccessCheck) return hostedAccessCheck
  hostedAccessCheck = (async () => {
    const url = `${config.marrowCloudApiUrl.replace(/\/$/, "")}/v1/entitlements`
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${config.marrowCloudToken}` },
      })
      if (!res.ok) {
        if (res.status === 402) {
          noteHostedModelUnavailable(new Error(`Marrow Cloud entitlement ${res.status}`))
        }
        return
      }
      const entitlement = await res.json() as Record<string, unknown>
      const hasHostedAccess = Boolean(entitlement["hosted_model_access"] ?? entitlement["hosted_model_enabled"])
      if (hasHostedAccess && entitlement["status"] === "active") {
        clearHostedModelUnavailable()
      } else {
        noteHostedModelUnavailable(new Error("hosted_model_not_enabled"))
      }
    } catch (err) {
      console.warn(`[provider] Could not verify Marrow Cloud entitlement: ${(err as Error).message}`)
    } finally {
      hostedAccessCheck = null
    }
  })()
  return hostedAccessCheck
}

export function hasUsableProviderForModel(model: string): boolean {
  if (model.startsWith("marrow/")) {
    return hasMarrowCloudDeviceSession() && !isHostedModelTemporarilyUnavailable()
  }
  if (model.startsWith("ollama/")) return config.ollamaEnabled
  if (model.startsWith("claude")) return !!config.anthropicApiKey
  for (const route of COMPAT_ROUTES) {
    if (!model.startsWith(route.prefix)) continue
    if (route.prefix === "ollama/") return config.ollamaEnabled
    return !!route.key()
  }
  return !!config.openaiApiKey || hasFallbackProvider()
}

export function getProvider(model: string): ModelProvider {
  if (model.startsWith("claude")) {
    if (!config.anthropicApiKey) {
      return new MissingProvider("ANTHROPIC_API_KEY is not configured for the selected Claude model.")
    }
    const primary = new AnthropicProvider(config.anthropicApiKey)
    return primary
  }

  for (const route of COMPAT_ROUTES) {
    if (!model.startsWith(route.prefix)) continue
    if (route.prefix === "marrow/" && !hasMarrowCloudDeviceSession()) {
      return new MissingProvider("Marrow Cloud needs a refreshed device-bound sign-in. Open Settings and click Refresh sign-in.")
    }
    const apiKey = route.key()
    if (apiKey === "ollama") {
      if (!config.ollamaEnabled) return new MissingProvider("Local Ollama is not configured. Sign in to Marrow Cloud or choose a configured provider in Settings.")
      return new OpenAIProvider("ollama", route.baseURL, { stripPrefix: route.stripPrefix })
    }
    if (!apiKey) return new MissingProvider(`No provider is configured for the selected "${route.prefix}" model route.`)
    if (route.prefix === "marrow/" && isHostedModelTemporarilyUnavailable()) {
      return new MissingProvider(
        "Marrow Cloud is signed in, but hosted AI is not enabled for this account yet. Marrow will stay quiet in the background until Cloud is enabled."
      )
    }
    const primary = new OpenAIProvider(apiKey, route.baseURL, {
      stripPrefix: route.stripPrefix,
      ...(route.headers ? { defaultHeaders: route.headers() } : {}),
    })
    return primary
  }

  if (!config.openaiApiKey) {
    return firstAvailableProvider() ?? new MissingProvider(
      "No model provider is available. Sign in to Marrow Cloud from Settings, add a provider in Settings, or choose a configured local Ollama model."
    )
  }

  const primary = new OpenAIProvider(config.openaiApiKey)
  return primary
}

function firstAvailableProvider(options: { skipMarrow?: boolean } = {}): ModelProvider | null {
  if (!options.skipMarrow && hasMarrowCloudDeviceSession() && !isHostedModelTemporarilyUnavailable()) {
    return new ModelOverrideProvider(
      new OpenAIProvider(
        config.marrowCloudToken,
        `${config.marrowCloudApiUrl.replace(/\/$/, "")}/v1/proxy/openai`,
        { defaultHeaders: marrowCloudHeaders() }
      ),
      "gpt-4o-mini"
    )
  }
  if (config.anthropicApiKey) {
    return new ModelOverrideProvider(new AnthropicProvider(config.anthropicApiKey), "claude-sonnet-4-20250514")
  }
  if (config.openaiApiKey) {
    return new ModelOverrideProvider(new OpenAIProvider(config.openaiApiKey), "gpt-4o-mini")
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
  if (config.ollamaEnabled && config.ollamaBaseUrl) {
    return new ModelOverrideProvider(new OpenAIProvider("ollama", config.ollamaBaseUrl), "llama3.1")
  }
  return null
}

function hasFallbackProvider(options: { skipMarrow?: boolean } = {}): boolean {
  return !!firstAvailableProvider(options)
}

function marrowCloudHeaders(): Record<string, string> {
  return config.marrowCloudDeviceSecret
    ? { "x-marrow-device-secret": config.marrowCloudDeviceSecret }
    : {}
}

function hasMarrowCloudDeviceSession(): boolean {
  return !!(config.marrowCloudToken && config.marrowCloudDeviceSecret)
}
