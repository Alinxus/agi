// Session situational awareness — the "what is this user actually trying to do" layer.
// Maintains a rolling model of user intent, built from signals + conversation history.
// Detects temporal patterns: stuck on an error for 10+ min, same URL for 20+ min, etc.
// Injected into every agent prompt and used by the reactor for proactive surfaces.

import { getProvider } from "../providers/index.js"
import { config } from "../config.js"
import type { ContextSignal } from "./buffer.js"
import type { Message } from "../../../protocol/types.js"

// ── Types ─────────────────────────────────────────────────────────────────────

export interface StuckPattern {
  type: "stuck_error" | "long_browser" | "idle_mid_task" | "repeated_action" | "long_same_file"
  description: string
  durationMs: number
  detail: string
}

// ── State ─────────────────────────────────────────────────────────────────────

let _awarenessText = ""
let _lastUpdate = 0
const UPDATE_INTERVAL = 90_000  // synthesize new summary every 90s

// Temporal tracking maps — used to detect stuck patterns without LLM calls
const _appStartTimes = new Map<string, number>()        // app → when user switched to it
const _urlStartTimes = new Map<string, number>()        // url → when user first opened it
const _errorFirstSeen = new Map<string, number>()       // error fingerprint → first seen
const _recentSignals: ContextSignal[] = []              // rolling last-200 signals

// ── Public API ────────────────────────────────────────────────────────────────

export function getAwarenessContext(): string {
  return _awarenessText
}

export function recordSignal(signal: ContextSignal): void {
  _recentSignals.push(signal)
  if (_recentSignals.length > 200) _recentSignals.shift()

  const now = signal.timestamp || Date.now()

  switch (signal.type) {
    case "app_focus":
      if (!_appStartTimes.has(signal.value)) {
        _appStartTimes.set(signal.value, now)
      }
      // Clear apps that haven't been focused in 2 hours
      for (const [app, ts] of _appStartTimes) {
        if (app !== signal.value && now - ts > 2 * 60 * 60 * 1000) _appStartTimes.delete(app)
      }
      break

    case "active_url":
      if (signal.value && !_urlStartTimes.has(signal.value)) {
        _urlStartTimes.set(signal.value, now)
      }
      // Expire URLs older than 2 hours
      for (const [url, ts] of _urlStartTimes) {
        if (url !== signal.value && now - ts > 2 * 60 * 60 * 1000) _urlStartTimes.delete(url)
      }
      break

    case "window_text": {
      // Fingerprint errors — track first time we saw each distinct error
      const errorMatches = signal.value.match(
        /(Error:|error TS\d+|ENOENT|ECONNREFUSED|TypeError|ReferenceError|SyntaxError|Traceback|Exception:|FAILED)/g
      )
      if (errorMatches) {
        const fingerprint = errorMatches[0] + signal.value.slice(-100).replace(/\s+/g, " ").slice(0, 60)
        if (!_errorFirstSeen.has(fingerprint)) {
          _errorFirstSeen.set(fingerprint, now)
        }
        // Expire errors older than 30 min
        for (const [fp, ts] of _errorFirstSeen) {
          if (now - ts > 30 * 60 * 1000) _errorFirstSeen.delete(fp)
        }
      }
      break
    }
  }

  // Kick off a new synthesis if due
  if (now - _lastUpdate > UPDATE_INTERVAL) {
    _lastUpdate = now
    synthesizeAwareness(_recentSignals).catch(() => {})
  }
}

// Get temporal stuck patterns — pure math, no LLM
export function getStuckPatterns(): StuckPattern[] {
  const now = Date.now()
  const patterns: StuckPattern[] = []

  // Errors persisting for > 10 minutes
  for (const [fp, firstSeen] of _errorFirstSeen) {
    const dur = now - firstSeen
    if (dur > 10 * 60 * 1000) {
      patterns.push({
        type: "stuck_error",
        description: `Error has been on screen for ${Math.round(dur / 60000)} minutes`,
        durationMs: dur,
        detail: fp,
      })
    }
  }

  // Same URL open for > 20 minutes (likely research / stuck)
  for (const [url, firstSeen] of _urlStartTimes) {
    const dur = now - firstSeen
    if (dur > 20 * 60 * 1000 && url.startsWith("http")) {
      patterns.push({
        type: "long_browser",
        description: `Been on ${new URL(url).hostname} for ${Math.round(dur / 60000)} minutes`,
        durationMs: dur,
        detail: url,
      })
    }
  }

  return patterns
}

// Trigger an immediate awareness update (called when user sends a message,
// so the next proactive surface has fresh context)
export async function refreshAwareness(history: Message[]): Promise<void> {
  await synthesizeAwareness(_recentSignals, history)
}

// ── LLM synthesis ─────────────────────────────────────────────────────────────

async function synthesizeAwareness(
  signals: ContextSignal[],
  history?: Message[]
): Promise<void> {
  if (signals.length === 0) return

  const now = Date.now()
  const recent = signals.slice(-60)  // last 60 signals

  // Build a compact representation of what's been happening
  const appTimes: Record<string, number> = {}
  let lastWindowTitle = ""
  let lastUrl = ""
  let selectedTexts: string[] = []
  const errors: string[] = []

  for (const s of recent) {
    if (s.type === "app_focus") {
      appTimes[s.value] = (appTimes[s.value] ?? 0) + 1
    }
    if (s.type === "window_title") lastWindowTitle = s.value
    if (s.type === "active_url") lastUrl = s.value
    if (s.type === "selected_text" && s.value.length > 20) {
      selectedTexts.push(s.value.slice(0, 100))
    }
    if (s.type === "window_text") {
      const m = s.value.match(/(Error:[^\n]{0,80}|error TS\d+[^\n]{0,60})/g)
      if (m) errors.push(...m.slice(0, 2))
    }
  }

  const topApps = Object.entries(appTimes)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([app]) => app)
    .join(", ")

  const recentConversation = history
    ? history.slice(-4).map(m => `${m.role}: ${(typeof m.content === "string" ? m.content : "[media]").slice(0, 120)}`).join("\n")
    : ""

  const contextSummary = [
    topApps ? `Apps used: ${topApps}` : "",
    lastWindowTitle ? `Current window: ${lastWindowTitle}` : "",
    lastUrl ? `Current URL: ${lastUrl}` : "",
    selectedTexts.length ? `Recently selected: "${selectedTexts.slice(-2).join('", "')}"` : "",
    errors.length ? `Errors seen: ${[...new Set(errors)].slice(0, 3).join(" | ")}` : "",
    recentConversation ? `Recent chat:\n${recentConversation}` : "",
  ].filter(Boolean).join("\n")

  if (!contextSummary.trim()) return

  const prompt = `Based on what a user's computer is showing right now, synthesize:
1. What they are working on (specific — not "coding" but "fixing the auth bug in auth.ts")
2. What they are trying to accomplish (the goal, not the current action)
3. Any problems they seem to be hitting

${contextSummary}

Output: 2-3 sentences max. Be specific. No preamble. This is injected into an AI agent's context so it can help proactively.`

  try {
    const provider = getProvider(config.defaultModel)
    let text = ""
    for await (const chunk of provider.chat(
      [{ role: "user", content: prompt }],
      { model: config.defaultModel, maxTokens: 120, temperature: 0 }
    )) {
      if (chunk.type === "text") text += chunk.delta
    }
    if (text.trim()) {
      _awarenessText = text.trim()
      console.log(`[awareness] ${_awarenessText.slice(0, 100)}`)
    }
  } catch {
    // non-fatal
  }
}
