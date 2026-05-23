import "dotenv/config"
import { config as dotenvLoad } from "dotenv"
import { join } from "path"
import { homedir } from "os"
// Load ~/.marrow/.env — user credentials live here (email, spotify, calendar, etc.)
// override: false means cwd .env wins if the same key is set in both
dotenvLoad({ path: join(homedir(), ".marrow", ".env"), override: false })

function require(key: string): string {
  const val = process.env[key]
  if (!val) throw new Error(`Missing required env var: ${key}`)
  return val
}

function optional(key: string, fallback: string): string {
  return process.env[key] ?? fallback
}

function optionalBool(key: string, fallback: boolean): boolean {
  const value = optional(key, fallback ? "1" : "0").trim().toLowerCase()
  return value === "1" || value === "true" || value === "yes" || value === "on"
}

function syncMode(key: string): "local" | "cloud" {
  return optional(key, "local").trim().toLowerCase() === "cloud" ? "cloud" : "local"
}

function autoDefaultModel(): string {
  if (process.env["MARROW_CLOUD_TOKEN"]) return "marrow/gpt-4o-mini"
  if (process.env["OPENAI_API_KEY"]) return "gpt-4o-mini"
  if (process.env["ANTHROPIC_API_KEY"]) return "claude-3-5-haiku-latest"
  if (process.env["OPENROUTER_API_KEY"]) return "openrouter/openai/gpt-4o-mini"
  if (process.env["GEMINI_API_KEY"]) return "gemini-2.0-flash"
  if (process.env["GROQ_API_KEY"]) return "groq/llama-3.3-70b-versatile"
  if (process.env["DEEPSEEK_API_KEY"]) return "deepseek-chat"
  if (process.env["MISTRAL_API_KEY"]) return "mistral-small-latest"
  return "ollama/llama3.1"
}

function autoAgentModel(): string {
  if (process.env["MARROW_CLOUD_TOKEN"]) return "marrow/gpt-4o"
  if (process.env["OPENAI_API_KEY"]) return "gpt-5.4"
  if (process.env["ANTHROPIC_API_KEY"]) return "claude-sonnet-4-20250514"
  if (process.env["OPENROUTER_API_KEY"]) return "openrouter/anthropic/claude-3.5-sonnet"
  if (process.env["GEMINI_API_KEY"]) return "gemini-2.0-flash"
  if (process.env["GROQ_API_KEY"]) return "groq/llama-3.3-70b-versatile"
  if (process.env["DEEPSEEK_API_KEY"]) return "deepseek-chat"
  if (process.env["MISTRAL_API_KEY"]) return "mistral-large-latest"
  return "ollama/llama3.1"
}

export const config = {
  port: parseInt(optional("BRAIN_PORT", "7700")),
  defaultModel: optional("DEFAULT_MODEL", autoDefaultModel()),
  // agentModel: the heavy reasoning model for the main agent loop.
  // Background tasks, skill gen, self-improver all use defaultModel.
  agentModel: optional("AGENT_MODEL", autoAgentModel()),

  anthropicApiKey: optional("ANTHROPIC_API_KEY", ""),
  openaiApiKey: optional("OPENAI_API_KEY", ""),
  geminiApiKey: optional("GEMINI_API_KEY", ""),
  deepseekApiKey: optional("DEEPSEEK_API_KEY", ""),
  openrouterApiKey: optional("OPENROUTER_API_KEY", ""),
  groqApiKey: optional("GROQ_API_KEY", ""),
  mistralApiKey: optional("MISTRAL_API_KEY", ""),
  ollamaBaseUrl: optional("OLLAMA_BASE_URL", "http://localhost:11434/v1"),
  marrowCloudApiUrl: optional("MARROW_CLOUD_API_URL", "http://localhost:8787"),
  marrowCloudToken: optional("MARROW_CLOUD_TOKEN", ""),

  deepgramApiKey: optional("DEEPGRAM_API_KEY", ""),
  deepgramUseCloud: optional("DEEPGRAM_USE_CLOUD", process.env["MARROW_CLOUD_TOKEN"] ? "1" : "0") === "1",
  deepgramModel: optional("DEEPGRAM_MODEL", "nova-3"),
  deepgramTtsEnabled: optional("DEEPGRAM_TTS", process.env["MARROW_CLOUD_TOKEN"] ? "1" : "0") === "1",
  deepgramTtsModel: optional("DEEPGRAM_TTS_MODEL", "aura-2-luna-en"),

  retainDbApiKey: optional("RETAINDB_API_KEY", ""),
  retainDbBaseUrl: optional("RETAINDB_BASE_URL", "https://api.retaindb.com"),

  telemetryEnabled: optionalBool("MARROW_TELEMETRY", true),
  memorySyncMode: syncMode("MARROW_MEMORY_SYNC"),
  conversationSyncMode: syncMode("MARROW_CONVERSATION_SYNC"),
  trainingOptIn: optionalBool("MARROW_TRAINING_OPT_IN", false),

  voiceEnabled: !!(process.env["OPENAI_API_KEY"] || process.env["MARROW_CLOUD_TOKEN"] || process.env["DEEPGRAM_API_KEY"]),
} as const
