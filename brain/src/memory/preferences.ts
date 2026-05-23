// Preference learning — when the user corrects Marrow, it writes to memory.
// Detects correction signals in conversation and stores the updated behavior.
// Persists to ~/.marrow/preferences.json — survives restarts.
import { getProvider } from "../providers/index.js"
import { config } from "../config.js"
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "fs"
import { join } from "path"
import { homedir } from "os"
import type { Message } from "../../../protocol/types.js"

const PREFS_PATH = join(homedir(), ".marrow", "preferences.json")

const CORRECTION_DETECTOR_SYSTEM = `You detect user corrections to an AI assistant's behavior.

Output ONLY JSON: { "isCorrection": true/false, "preference": "one-line rule to remember", "category": "style|behavior|factual|preference" }

A correction is when the user says things like:
- "No, don't do that"
- "I prefer X over Y"
- "Stop doing Z"
- "Actually, I want..."
- "That's wrong, it should be..."
- "Next time, just..."

If not a correction, output { "isCorrection": false }`

export interface Preference {
  rule: string
  category: string
  timestamp: number
  source: string // what the user said
}

// Disk-backed cache — loads from ~/.marrow/preferences.json on startup
const preferenceCache: Preference[] = loadFromDisk()

function loadFromDisk(): Preference[] {
  try {
    if (existsSync(PREFS_PATH)) {
      const data = JSON.parse(readFileSync(PREFS_PATH, "utf-8")) as Preference[]
      console.log(`[preferences] Loaded ${data.length} preferences from disk`)
      return data
    }
  } catch {
    // ignore parse errors, start fresh
  }
  return []
}

function saveToDisk(): void {
  try {
    const dir = join(homedir(), ".marrow")
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    writeFileSync(PREFS_PATH, JSON.stringify(preferenceCache.slice(-100)))
  } catch {
    // non-fatal
  }
}

export async function detectAndStoreCorrection(
  userMessage: string,
  previousAssistantMessage: string
): Promise<Preference | null> {
  const provider = getProvider(config.defaultModel)
  const messages: Message[] = [
    {
      role: "user",
      content: `Previous assistant message: "${previousAssistantMessage.slice(0, 200)}"\n\nUser reply: "${userMessage}"`,
    },
  ]

  let raw = ""
  for await (const chunk of provider.chat(messages, {
    model: config.defaultModel,
    systemPrompt: CORRECTION_DETECTOR_SYSTEM,
    maxTokens: 128,
    temperature: 0,
  })) {
    if (chunk.type === "text") raw += chunk.delta
  }

  try {
    const clean = raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim()
    const parsed = JSON.parse(clean) as { isCorrection: boolean; preference?: string; category?: string }
    if (!parsed.isCorrection || !parsed.preference) return null

    const pref: Preference = {
      rule: parsed.preference,
      category: parsed.category ?? "behavior",
      timestamp: Date.now(),
      source: userMessage,
    }

    preferenceCache.push(pref)
    saveToDisk()
    return pref
  } catch {
    return null
  }
}

export function getPreferenceContext(): string {
  if (preferenceCache.length === 0) return ""
  return `[User preferences — always follow these]\n${preferenceCache
    .slice(-10)
    .map((p) => `- ${p.rule}`)
    .join("\n")}`
}

export function loadPreferences(prefs: Preference[]): void {
  preferenceCache.push(...prefs)
}
