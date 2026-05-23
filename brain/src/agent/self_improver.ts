// Self-improver — Marrow learns from its mistakes automatically.
//
// When the user corrects the agent (says something was wrong, redo it, or
// provides explicit feedback), we record the correction. When 3+ unreviewed
// corrections accumulate, a background LLM run analyzes the pattern and:
//   1. Appends new behavioral guidelines to ~/.marrow/MEMORY.md
//   2. Optionally updates ~/.marrow/custom_capabilities.md
//
// This creates a genuine self-improvement loop: the system gets measurably
// better at its recurring failures without explicit user intervention.

import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { homedir } from "node:os"
import { getProvider } from "../providers/index.js"
import { config } from "../config.js"

const MARROW_HOME = join(homedir(), ".marrow")
const CORRECTIONS_FILE = join(MARROW_HOME, "corrections.jsonl")
const MEMORY_FILE = join(MARROW_HOME, "MEMORY.md")
const CAPABILITIES_FILE = join(MARROW_HOME, "custom_capabilities.md")
const IMPROVER_STATE_FILE = join(MARROW_HOME, "improver_state.json")

const MIN_CORRECTIONS_TO_ANALYZE = 3
const ANALYZE_COOLDOWN_HOURS = 6   // don't re-analyze more often than this

// ── Types ────────────────────────────────────────────────────────────────────

interface Correction {
  ts: number
  userMessage: string      // what the user said (the correction)
  priorResponse: string    // what the agent said that was wrong
  processed: boolean
}

interface ImproverState {
  last_run_at: number | null
  total_processed: number
}

// ── I/O helpers ──────────────────────────────────────────────────────────────

function ensureMarrowHome(): void {
  if (!existsSync(MARROW_HOME)) mkdirSync(MARROW_HOME, { recursive: true })
}

function loadCorrections(): Correction[] {
  try {
    if (!existsSync(CORRECTIONS_FILE)) return []
    return readFileSync(CORRECTIONS_FILE, "utf-8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Correction)
  } catch {
    return []
  }
}

function saveCorrections(corrections: Correction[]): void {
  ensureMarrowHome()
  writeFileSync(CORRECTIONS_FILE, corrections.map((c) => JSON.stringify(c)).join("\n") + "\n")
}

function loadState(): ImproverState {
  try {
    if (existsSync(IMPROVER_STATE_FILE)) {
      return JSON.parse(readFileSync(IMPROVER_STATE_FILE, "utf-8")) as ImproverState
    }
  } catch { /* ignore */ }
  return { last_run_at: null, total_processed: 0 }
}

function saveState(s: ImproverState): void {
  ensureMarrowHome()
  writeFileSync(IMPROVER_STATE_FILE, JSON.stringify(s, null, 2))
}

// ── Correction detection heuristics ──────────────────────────────────────────

const CORRECTION_PATTERNS = [
  /\b(no|wrong|incorrect|that'?s?\s+(not|wrong)|don'?t|stop|redo|again|fix)\b/i,
  /\b(that'?s\s+not\s+(right|what|correct)|you\s+(misunderstood|got\s+it\s+wrong|did\s+the\s+wrong))\b/i,
  /\b(i\s+(didn'?t|said|asked|wanted|meant)\s+(ask|say|want|mean))/i,
  /\b(actually|wait|hold\s+on|no\s+no|that\s+was\s+(wrong|bad|incorrect))\b/i,
]

export function looksLikeCorrection(userMessage: string, priorResponse: string): boolean {
  if (!priorResponse || priorResponse.length < 20) return false
  if (userMessage.length < 5) return false
  return CORRECTION_PATTERNS.some((p) => p.test(userMessage))
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Record a correction. Call this whenever looksLikeCorrection() returns true.
 * Fire-and-forget.
 */
export function recordCorrection(userMessage: string, priorResponse: string): void {
  try {
    ensureMarrowHome()
    const entry: Correction = {
      ts: Date.now(),
      userMessage: userMessage.slice(0, 500),
      priorResponse: priorResponse.slice(0, 500),
      processed: false,
    }
    appendFileSync(CORRECTIONS_FILE, JSON.stringify(entry) + "\n")
    console.log("[self_improver] Correction recorded")
  } catch (err) {
    console.error("[self_improver] Failed to record correction:", (err as Error).message)
  }
}

/**
 * Analyze accumulated corrections and update MEMORY.md if enough have piled up.
 * Call this at the end of each agent run. Fire-and-forget — never throws.
 */
export async function maybeSelfImprove(): Promise<void> {
  try {
    await _analyze()
  } catch (err) {
    console.error("[self_improver] Analysis error:", (err as Error).message)
  }
}

async function _analyze(): Promise<void> {
  const state = loadState()

  // Cooldown check
  if (state.last_run_at !== null) {
    const hoursSince = (Date.now() - state.last_run_at) / 3_600_000
    if (hoursSince < ANALYZE_COOLDOWN_HOURS) return
  }

  const corrections = loadCorrections()
  const unprocessed = corrections.filter((c) => !c.processed)

  if (unprocessed.length < MIN_CORRECTIONS_TO_ANALYZE) return

  console.log(`[self_improver] Analyzing ${unprocessed.length} corrections...`)

  const correctionText = unprocessed
    .map((c, i) =>
      `## Correction ${i + 1}\n**User said:** ${c.userMessage}\n**Prior agent response:** ${c.priorResponse}`
    )
    .join("\n\n")

  const existingMemory = existsSync(MEMORY_FILE)
    ? readFileSync(MEMORY_FILE, "utf-8").slice(0, 3000)
    : ""

  const prompt = `You are analyzing corrections made by a user to an AI agent named Marrow. Your job is to extract behavioral improvement rules that will prevent the same mistakes.

EXISTING GUIDELINES (do not repeat these):
${existingMemory || "(none yet)"}

RECENT CORRECTIONS:
${correctionText}

---

Analyze these corrections and generate:
1. 2-5 specific, actionable behavioral rules the agent should follow to avoid similar mistakes
2. Whether the agent's capabilities description should be updated

Rules must be:
- Concrete and specific ("When the user says X, do Y" not "be more careful")
- Based on actual patterns in the corrections
- Not already covered by existing guidelines

Respond with JSON:
{
  "rules": [
    "Rule text here (one clear sentence)"
  ],
  "capabilities_update": "Optional text to append to capabilities section (or null)",
  "summary": "One sentence describing the pattern of mistakes"
}

Respond ONLY with valid JSON.`

  const provider = getProvider(config.defaultModel)
  let jsonText = ""

  for await (const chunk of provider.chat(
    [{ role: "user", content: prompt }],
    { model: config.defaultModel, maxTokens: 800, temperature: 0.3 }
  )) {
    if (chunk.type === "text") jsonText += chunk.delta
    if (chunk.type === "stop") break
  }

  jsonText = jsonText.trim()
  const fenceMatch = jsonText.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fenceMatch) jsonText = fenceMatch[1]!.trim()

  let result: { rules: string[]; capabilities_update: string | null; summary: string }
  try {
    result = JSON.parse(jsonText) as typeof result
  } catch {
    console.log("[self_improver] Failed to parse LLM response")
    return
  }

  if (!result.rules?.length) {
    console.log("[self_improver] No rules generated")
    return
  }

  // Append rules to MEMORY.md
  const date = new Date().toISOString().slice(0, 10)
  const rulesSection = [
    `\n## Self-Improvement Rules (from ${date})`,
    `*Pattern identified: ${result.summary}*`,
    "",
    ...result.rules.map((r) => `- ${r}`),
    "",
  ].join("\n")

  ensureMarrowHome()
  appendFileSync(MEMORY_FILE, rulesSection)
  console.log(`[self_improver] ✓ Added ${result.rules.length} rules to MEMORY.md`)

  // Optional capabilities update
  if (result.capabilities_update && result.capabilities_update.trim().length > 10) {
    const cap = existsSync(CAPABILITIES_FILE)
      ? readFileSync(CAPABILITIES_FILE, "utf-8")
      : ""
    appendFileSync(CAPABILITIES_FILE, `\n\n# Added ${date}\n${result.capabilities_update.trim()}\n`)
    void cap  // suppress unused warning
    console.log("[self_improver] ✓ Updated custom_capabilities.md")
  }

  // Mark all processed
  const updatedCorrections = corrections.map((c) =>
    unprocessed.includes(c) ? { ...c, processed: true } : c
  )
  saveCorrections(updatedCorrections)

  // Update state
  saveState({
    last_run_at: Date.now(),
    total_processed: state.total_processed + unprocessed.length,
  })
}
