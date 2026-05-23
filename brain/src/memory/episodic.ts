// Episodic memory — what Marrow did today, this week.
// Stored as structured events. Powers "last time we did X..." reasoning.
// Persists to ~/.marrow/episodes.jsonl so history survives restarts.

import { existsSync, readFileSync, appendFileSync, mkdirSync } from "fs"
import { join } from "path"
import { homedir } from "os"
import { v4 as uuidv4 } from "uuid"
import type { RiskLevel } from "../../../protocol/types.js"

export interface Episode {
  id: string
  timestamp: number
  sessionId: string
  type: "task_completed" | "proactive_surface" | "tool_executed" | "user_correction"
  summary: string
  detail: Record<string, unknown>
  tags: string[]
}

const EPISODES_PATH = join(homedir(), ".marrow", "episodes.jsonl")
const MAX_EPISODES = 1000

function ensureDir(): void {
  const dir = join(homedir(), ".marrow")
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
}

function loadFromDisk(): Episode[] {
  try {
    if (!existsSync(EPISODES_PATH)) return []
    const lines = readFileSync(EPISODES_PATH, "utf-8").split("\n").filter(Boolean)
    // Keep last MAX_EPISODES entries (file can grow but we cap in-memory)
    return lines.slice(-MAX_EPISODES).map((l) => JSON.parse(l) as Episode)
  } catch {
    return []
  }
}

const episodes: Episode[] = loadFromDisk()

function persistEpisode(ep: Episode): void {
  try {
    ensureDir()
    appendFileSync(EPISODES_PATH, JSON.stringify(ep) + "\n")
  } catch {
    // Non-fatal — in-memory still works
  }
}

export function recordEpisode(ep: Omit<Episode, "id">): Episode {
  const entry: Episode = { id: uuidv4(), ...ep }
  episodes.push(entry)
  if (episodes.length > MAX_EPISODES) episodes.shift()
  persistEpisode(entry)
  return entry
}

export function queryEpisodes(params: {
  query?: string
  type?: Episode["type"]
  since?: number
  limit?: number
  tags?: string[]
}): Episode[] {
  let results = [...episodes]

  if (params.type) {
    results = results.filter((e) => e.type === params.type)
  }

  if (params.since) {
    results = results.filter((e) => e.timestamp >= params.since!)
  }

  if (params.tags?.length) {
    results = results.filter((e) => params.tags!.some((t) => e.tags.includes(t)))
  }

  if (params.query) {
    const q = params.query.toLowerCase()
    results = results.filter(
      (e) =>
        e.summary.toLowerCase().includes(q) ||
        e.tags.some((t) => t.toLowerCase().includes(q))
    )
  }

  return results.slice(-(params.limit ?? 20))
}

// Human-readable summary for LLM context injection — last 24h activity for this session
export function getEpisodicContext(sessionId: string): string {
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000
  const recent = episodes.filter(
    (e) => e.timestamp > dayAgo && e.sessionId === sessionId && e.type === "task_completed"
  )

  if (recent.length === 0) return ""

  return `[What Marrow did today]\n${recent
    .slice(-8)
    .map((e) => `- ${new Date(e.timestamp).toLocaleTimeString()}: ${e.summary}`)
    .join("\n")}`
}

// Across all sessions — useful for cross-session recall
export function getRecentActivityContext(limitDays = 3): string {
  const cutoff = Date.now() - limitDays * 24 * 60 * 60 * 1000
  const recent = episodes
    .filter((e) => e.timestamp > cutoff && e.type === "task_completed")
    .slice(-12)

  if (recent.length === 0) return ""

  return `[Recent activity — last ${limitDays} days]\n${recent
    .map((e) => `- ${new Date(e.timestamp).toLocaleDateString()} ${new Date(e.timestamp).toLocaleTimeString()}: ${e.summary}`)
    .join("\n")}`
}
