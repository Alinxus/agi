// Temporal pattern learning — what you do, when, and how.
// Learns from app_focus signals persisted to ~/.marrow/signals.jsonl.
// Computes per (weekday 0-6, hour 0-23) slot statistics. No LLM — pure math.
// Recomputes hourly and caches to ~/.marrow/temporal_cache.json.
// Output is injected into the agent system prompt via getTemporalContext().

import { appendFileSync, existsSync, readFileSync, writeFileSync, mkdirSync } from "fs"
import { createReadStream } from "fs"
import { createInterface } from "readline"
import { homedir } from "os"
import { join } from "path"

const MARROW_DIR = join(homedir(), ".marrow")
const SIGNALS_LOG = join(MARROW_DIR, "signals.jsonl")
const CACHE_FILE  = join(MARROW_DIR, "temporal_cache.json")
const LOOKBACK_DAYS = 60
const MIN_SLOT_SAMPLES = 12
const CACHE_TTL_MS = 3_600_000 // 1 hour

const PRODUCTIVE = new Set([
  "code", "cursor", "vim", "nvim", "emacs", "pycharm", "intellij",
  "webstorm", "goland", "rider", "xcode", "terminal", "iterm",
  "powershell", "windows terminal", "alacritty", "kitty", "warp",
  "word", "pages", "notion", "obsidian", "logseq", "typora",
  "excel", "numbers", "figma", "sketch", "photoshop", "zed",
])
const DISTRACTION = new Set([
  "x", "twitter", "reddit", "youtube", "netflix", "tiktok",
  "hulu", "instagram", "facebook", "twitch", "snapchat",
  "chess.com", "steam", "epic games", "roblox", "discord",
])
const MEETING = new Set(["zoom", "teams", "meet", "webex", "whereby", "loom"])

export interface SlotPattern {
  weekday: number
  hour: number
  sampleCount: number
  productiveRatio: number
  distractionRatio: number
  topApps: string[]
  driftRisk: number
  focusProbability: number
  energyScore: number
  avgSessionMins: number
}

interface AppSignal {
  app: string
  ts: number
}

function ensureDir(): void {
  if (!existsSync(MARROW_DIR)) mkdirSync(MARROW_DIR, { recursive: true })
}

// Called by context/buffer.ts on every app_focus signal
export function persistAppSignal(app: string, ts: number): void {
  try {
    ensureDir()
    appendFileSync(SIGNALS_LOG, JSON.stringify({ app, ts }) + "\n")
  } catch {}
}

async function loadSignals(lookbackDays: number): Promise<AppSignal[]> {
  if (!existsSync(SIGNALS_LOG)) return []
  const cutoff = Date.now() - lookbackDays * 86_400_000
  const signals: AppSignal[] = []

  await new Promise<void>((resolve) => {
    const rl = createInterface({ input: createReadStream(SIGNALS_LOG), crlfDelay: Infinity })
    rl.on("line", (line) => {
      if (!line.trim()) return
      try {
        const s = JSON.parse(line) as AppSignal
        if (s.ts >= cutoff) signals.push(s)
      } catch {}
    })
    rl.on("close", resolve)
    rl.on("error", resolve)
  })

  return signals
}

function category(app: string): "productive" | "distraction" | "meeting" | "other" {
  const a = app.toLowerCase()
  if ([...PRODUCTIVE].some(p => a.includes(p))) return "productive"
  if ([...DISTRACTION].some(d => a.includes(d))) return "distraction"
  if ([...MEETING].some(m => a.includes(m)))     return "meeting"
  return "other"
}

async function computePatterns(lookbackDays = LOOKBACK_DAYS): Promise<Map<string, SlotPattern>> {
  const signals = await loadSignals(lookbackDays)
  if (signals.length < MIN_SLOT_SAMPLES) return new Map()

  const bySlot = new Map<string, AppSignal[]>()
  for (const s of signals) {
    const d = new Date(s.ts)
    const key = `${d.getDay()}:${d.getHours()}`
    const bucket = bySlot.get(key) ?? []
    bucket.push(s)
    bySlot.set(key, bucket)
  }

  const patterns = new Map<string, SlotPattern>()

  for (const [key, slot] of bySlot) {
    if (slot.length < MIN_SLOT_SAMPLES) continue
    const [wd, hr] = key.split(":").map(Number) as [number, number]
    const ordered = slot.sort((a, b) => a.ts - b.ts)
    const total = ordered.length

    const cats = ordered.map(s => category(s.app))
    const prodCount = cats.filter(c => c === "productive").length
    const distCount = cats.filter(c => c === "distraction").length

    // Top apps
    const freq = new Map<string, number>()
    for (const s of ordered) {
      const a = s.app.toLowerCase()
      freq.set(a, (freq.get(a) ?? 0) + 1)
    }
    const topApps = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(e => e[0])

    // Session durations (consecutive same-app runs)
    const sessions: number[] = []
    let curApp: string | null = null
    let curStart = 0
    for (const s of ordered) {
      const a = s.app.toLowerCase()
      if (a !== curApp) {
        if (curApp !== null) {
          const dur = (s.ts - curStart) / 60_000
          if (dur > 0 && dur < 300) sessions.push(dur)
        }
        curApp = a
        curStart = s.ts
      }
    }
    const avgSession = sessions.length ? sessions.reduce((a, b) => a + b, 0) / sessions.length : 5

    // Drift risk: P(distraction within 30 min | currently productive)
    const prodSignals = ordered.filter(s => category(s.app) === "productive")
    let driftOpps = 0, driftHits = 0
    for (const ps of prodSignals) {
      const window = ordered.filter(s => s.ts > ps.ts + 600_000 && s.ts < ps.ts + 1_800_000)
      if (window.length) {
        driftOpps++
        if (window.some(s => category(s.app) === "distraction")) driftHits++
      }
    }
    const driftRisk = driftOpps > 0 ? driftHits / driftOpps : 0.15

    // Focus probability: fraction of sessions >= 22 min
    const focusProb = sessions.length ? sessions.filter(s => s >= 22).length / sessions.length : 0.3

    // Energy: unique app switches / total (proxy for engagement)
    let switches = 0
    for (let i = 1; i < ordered.length; i++) {
      if (ordered[i]!.app !== ordered[i - 1]!.app) switches++
    }
    const energy = Math.min(1.0, switches / Math.max(1, total) * 3)

    patterns.set(key, {
      weekday: wd, hour: hr, sampleCount: total,
      productiveRatio: round(prodCount / total, 3),
      distractionRatio: round(distCount / total, 3),
      topApps,
      driftRisk: round(driftRisk, 3),
      focusProbability: round(focusProb, 3),
      energyScore: round(energy, 3),
      avgSessionMins: round(avgSession, 1),
    })
  }

  return patterns
}

function round(n: number, d: number): number {
  return Math.round(n * 10 ** d) / 10 ** d
}

// ── Cache management ──────────────────────────────────────────────────────────

let cachedPatterns: Map<string, SlotPattern> | null = null
let cacheTs = 0

async function loadOrCompute(): Promise<Map<string, SlotPattern>> {
  const now = Date.now()
  if (cachedPatterns && now - cacheTs < CACHE_TTL_MS) return cachedPatterns

  try {
    if (existsSync(CACHE_FILE)) {
      const raw = JSON.parse(readFileSync(CACHE_FILE, "utf-8")) as { ts: number; slots: Record<string, SlotPattern> }
      if (now - raw.ts < CACHE_TTL_MS) {
        cachedPatterns = new Map(Object.entries(raw.slots))
        cacheTs = now
        return cachedPatterns
      }
    }
  } catch {}

  const computed = await computePatterns()
  cachedPatterns = computed
  cacheTs = now

  try {
    ensureDir()
    const slots: Record<string, SlotPattern> = {}
    for (const [k, v] of computed) slots[k] = v
    writeFileSync(CACHE_FILE, JSON.stringify({ ts: now, slots }))
  } catch {}

  return computed
}

function getCurrentSlot(): { weekday: number; hour: number } {
  const d = new Date()
  return { weekday: d.getDay(), hour: d.getHours() }
}

export async function getSlotPattern(): Promise<SlotPattern | null> {
  const { weekday, hour } = getCurrentSlot()
  const patterns = await loadOrCompute()
  return patterns.get(`${weekday}:${hour}`) ?? null
}

export async function getTemporalContext(): Promise<string> {
  const slot = await getSlotPattern()
  if (!slot || slot.sampleCount < MIN_SLOT_SAMPLES) return ""

  const now = new Date()
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][now.getDay()] ?? ""
  const parts: string[] = []

  if (slot.productiveRatio > 0.65) {
    parts.push(`Typically strong focus (${Math.round(slot.productiveRatio * 100)}% productive on ${day} ${now.getHours()}h)`)
  } else if (slot.distractionRatio > 0.35) {
    parts.push(`Drift-prone time historically (${Math.round(slot.distractionRatio * 100)}% distraction on ${day} ${now.getHours()}h)`)
  }
  if (slot.driftRisk > 0.45) {
    parts.push(`High drift risk (${Math.round(slot.driftRisk * 100)}% chance of distraction in next 30 min)`)
  }
  if (slot.focusProbability > 0.55) {
    parts.push(`Good flow probability (${Math.round(slot.focusProbability * 100)}%)`)
  }
  if (slot.avgSessionMins > 35) {
    parts.push(`Typical deep sessions (~${Math.round(slot.avgSessionMins)} min)`)
  }
  if (slot.topApps.length) {
    parts.push(`Usual apps: ${slot.topApps.slice(0, 3).join(", ")}`)
  }

  return parts.length ? `[Your patterns]\n${parts.join(" | ")}` : ""
}

export async function predictDrift(): Promise<number> {
  const slot = await getSlotPattern()
  return slot?.driftRisk ?? 0.2
}

export async function isTypicalFocusTime(): Promise<boolean> {
  const slot = await getSlotPattern()
  return !!(slot && slot.productiveRatio > 0.6 && slot.focusProbability > 0.4)
}

// Background update loop — call once at startup
export function startTemporalUpdateLoop(): void {
  const tick = async () => {
    try {
      const computed = await computePatterns()
      cachedPatterns = computed
      cacheTs = Date.now()
      const slots: Record<string, SlotPattern> = {}
      for (const [k, v] of computed) slots[k] = v
      ensureDir()
      writeFileSync(CACHE_FILE, JSON.stringify({ ts: cacheTs, slots }))
    } catch {}
    setTimeout(tick, CACHE_TTL_MS)
  }
  setTimeout(tick, 90_000) // let startup settle
}
