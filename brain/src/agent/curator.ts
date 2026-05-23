// Skill curator — background maintenance of the skills library.
// Runs when the agent has been idle for 2+ hours and the last curator run
// was 7+ days ago. Archives skills unused for 30+ days (recoverable from
// agi/brain/skills/.archive/). Never deletes — only archives.

import { existsSync, readFileSync, writeFileSync } from "fs"
import { join } from "path"
import { listSkills, archiveSkill, SKILLS_DIR } from "./skills.js"
import { getProvider } from "../providers/index.js"
import { config } from "../config.js"

const STATE_PATH = join(SKILLS_DIR, ".curator_state.json")
const INTERVAL_MS = 7 * 24 * 60 * 60 * 1000    // 7 days
const STALE_DAYS = 30                              // archive if unused for this long
const MIN_IDLE_MS = 2 * 60 * 60 * 1000           // only run if idle for 2+ hours

interface CuratorState {
  lastRunAt: number | null
  lastRunSummary: string | null
  runCount: number
}

function loadState(): CuratorState {
  try {
    if (existsSync(STATE_PATH)) {
      return JSON.parse(readFileSync(STATE_PATH, "utf-8")) as CuratorState
    }
  } catch { /* ignore */ }
  return { lastRunAt: null, lastRunSummary: null, runCount: 0 }
}

function saveState(state: CuratorState): void {
  try {
    writeFileSync(STATE_PATH, JSON.stringify(state, null, 2))
  } catch { /* non-fatal */ }
}

export function shouldRunCurator(): boolean {
  const state = loadState()
  if (!state.lastRunAt) return true
  return Date.now() - state.lastRunAt > INTERVAL_MS
}

// Called from server.ts when the agent becomes idle (isBusy → false)
let _lastBusyAt = Date.now()
let _curating = false

export function recordIdleStart(): void {
  _lastBusyAt = Date.now()
}

export async function maybeRunCurator(): Promise<void> {
  if (_curating) return
  const idleDuration = Date.now() - _lastBusyAt
  if (idleDuration < MIN_IDLE_MS) return
  if (!shouldRunCurator()) return

  _curating = true
  try {
    await runCurator()
  } catch (err) {
    console.error("[curator] Error:", err)
  } finally {
    _curating = false
  }
}

async function runCurator(): Promise<void> {
  const skills = listSkills()
  if (skills.length === 0) return

  const now = Date.now()
  const staleThreshold = now - STALE_DAYS * 24 * 60 * 60 * 1000

  // Classify skills as stale or active without LLM for speed
  const stale = skills.filter((s) => {
    if (!s.lastUsed) {
      // If no lastUsed but has created, check if created > STALE_DAYS ago
      if (!s.created) return true
      return new Date(s.created).getTime() < staleThreshold
    }
    return new Date(s.lastUsed).getTime() < staleThreshold
  })

  const active = skills.filter((s) => !stale.includes(s))

  if (stale.length === 0 && active.length <= 5) {
    // Nothing to do — update state and return
    const state = loadState()
    saveState({ ...state, lastRunAt: now, lastRunSummary: "All skills are active.", runCount: state.runCount + 1 })
    return
  }

  console.log(`[curator] Running skill review: ${skills.length} skills, ${stale.length} stale`)

  // Use LLM to identify which stale skills to archive vs consolidate
  let archiveList: string[] = []
  if (stale.length > 0) {
    const skillSummaries = skills.map((s) =>
      `${s.name}: ${s.description} [last_used: ${s.lastUsed ?? "never"}, created: ${s.created ?? "unknown"}]`
    ).join("\n")

    const prompt = `You are reviewing a collection of saved skills for a personal AI assistant.
Identify which skills to archive (remove from the active list — they're recoverable).

Skills to consider archiving (unused for 30+ days):
${stale.map((s) => `- ${s.name}: ${s.description}`).join("\n")}

All current skills for context:
${skillSummaries}

Rules:
- Archive: skills that are stale AND unlikely to be needed again (one-off tasks, outdated procedures, superseded by newer skills)
- Keep: skills that might still be useful even if unused recently (foundational workflows, infrequent but important tasks)
- Never archive more than half the total skills in one run

Reply with ONLY a JSON array of skill names to archive, e.g. ["skill-name-1", "skill-name-2"]
If nothing should be archived, reply with []`

    try {
      const provider = getProvider(config.defaultModel)
      let raw = ""
      for await (const chunk of provider.chat(
        [{ role: "user", content: prompt }],
        { model: config.defaultModel, maxTokens: 200, temperature: 0 }
      )) {
        if (chunk.type === "text") raw += chunk.delta
      }
      const clean = raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim()
      archiveList = JSON.parse(clean) as string[]
      if (!Array.isArray(archiveList)) archiveList = []
      // Cap at half the total skills
      const maxArchive = Math.floor(skills.length / 2)
      archiveList = archiveList.slice(0, maxArchive)
    } catch (err) {
      console.error("[curator] LLM review failed:", err)
      // Fall back to archiving only clearly stale with no description
      archiveList = stale.filter((s) => !s.description || s.description.length < 10).map((s) => s.name)
    }
  }

  let archived = 0
  for (const name of archiveList) {
    if (archiveSkill(name)) {
      archived++
      console.log(`[curator] Archived skill: ${name}`)
    }
  }

  const state = loadState()
  const summary = archived > 0
    ? `Archived ${archived} stale skill(s): ${archiveList.slice(0, 3).join(", ")}${archiveList.length > 3 ? "..." : ""}`
    : `Reviewed ${skills.length} skills, all retained.`

  saveState({
    lastRunAt: now,
    lastRunSummary: summary,
    runCount: state.runCount + 1,
  })

  console.log(`[curator] Done: ${summary}`)
}
