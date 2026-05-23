// Event-driven action engine — the heart of Marrow's ambient intelligence.
// Reacts to context signal changes, not timers.
// Detects patterns in what you're looking at, surfaces insights, pre-computes answers.
// No gate. No critic. No cooldowns. If it's worth saying, it gets said.

import { getProvider } from "../providers/index.js"
import { formatContextForPrompt } from "./buffer.js"
import { config } from "../config.js"
import { getAwarenessContext, getStuckPatterns } from "./session_awareness.js"
import { deriveMomentState } from "./moment_state.js"
import { evaluateMomentOpportunity } from "../proactivity/opportunity.js"
import { derivePersonalState } from "../personal/state.js"
import { evaluateProactiveQuality } from "../proactivity/quality_gate.js"
import type { ContextSnapshot } from "./buffer.js"
import type { ProactiveOpportunityRecord } from "../spine/db.js"

export interface Reaction {
  topic: string
  text: string          // What to surface to the user (already generated)
  urgency: "high" | "medium" | "low"
  requiresConfirmation: boolean
  autoExecute?: boolean // skip banner, run agent directly
  agentPrompt?: string  // directive for the agent when user confirms or autoExecute is true
  proactiveMode?: ProactiveOpportunityRecord["mode"]
  confidence?: number
}

type ReactorCallback = (r: Reaction) => void
let _cb: ReactorCallback | null = null
let _prev: ContextSnapshot | null = null
const _debounce = new Map<string, ReturnType<typeof setTimeout>>()
const _fired = new Map<string, number>()  // topic → last fire timestamp

const TOPIC_COOLDOWN: Record<string, number> = {
  terminal_error: 30_000,
  build_failure:  30_000,
  test_failure:   30_000,
  github_pr:      120_000,
  error_page:     60_000,
  selection:      5_000,
  stuck_error:    5 * 60_000,    // re-fire every 5 min if still stuck
  long_browser:   10 * 60_000,   // re-fire every 10 min
  idle_mid_task:  5 * 60_000,
  moment_security_risk: 60_000,
  moment_creative_prep: 10 * 60_000,
  moment_coding_blocker: 5 * 60_000,
  moment_sensitive_draft: 3 * 60_000,
  moment_open_loop: 15 * 60_000,
  default:        15_000,
}

// Temporal pattern check — runs independently of signal changes
let _temporalTimer: ReturnType<typeof setInterval> | null = null

function startTemporalPatternLoop(): void {
  if (_temporalTimer) return
  _temporalTimer = setInterval(() => {
    if (!_cb) return
    const patterns = getStuckPatterns()
    for (const p of patterns) {
      schedule(p.type, 0, async () => {
        const insight = await quickInsight(
          `The user has been stuck: ${p.description}\nDetail: ${p.detail}\n\nOne sentence: what's probably going on and what would help?`,
          `The user has been ${p.description}. ${p.detail ? `Context: ${p.detail}` : ""} Look at what they're working on and help them get unstuck.`
        )
        if (insight) fire({
          topic: p.type,
          ...insight,
          urgency: p.durationMs > 15 * 60_000 ? "high" : "medium",
          requiresConfirmation: false,
        })
      })
    }
  }, 2 * 60_000)  // check every 2 minutes
}

export function startReactor(cb: ReactorCallback): void {
  _cb = cb
  startTemporalPatternLoop()
}

// Called from buffer.ts on every pushSignal
export function notifySnapshot(cur: ContextSnapshot): void {
  if (!_cb) return
  if (!_prev) { _prev = { ...cur }; return }
  runDetectors(cur, _prev)
  _prev = { ...cur }
}

// ── Pattern detectors ────────────────────────────────────────────────────────
// Pure pattern matching — no model calls. Fast, deterministic.

function runDetectors(cur: ContextSnapshot, prev: ContextSnapshot): void {
  const isTerminal = /terminal|cmd|powershell|bash|wsl|iterm|hyper|console/i.test(cur.focusedApp)
  const isEditor   = /code|cursor|vim|neovim|sublime|jetbrains|xcode|rider|goland/i.test(cur.focusedApp)
  const isBrowser  = /chrome|firefox|safari|arc|edge|brave/i.test(cur.focusedApp)

  const moment = deriveMomentState(cur)
  const personal = derivePersonalState(cur, moment)
  const opportunity = evaluateMomentOpportunity(moment, personal)
  if (opportunity) {
    schedule(opportunity.topic, 0, async () => {
      fire({
        topic: opportunity.topic,
        text: opportunity.text,
        urgency: opportunity.urgency,
        requiresConfirmation: opportunity.requiresConfirmation,
        proactiveMode: opportunity.mode,
        confidence: opportunity.confidence,
        ...(opportunity.agentPrompt ? { agentPrompt: opportunity.agentPrompt } : {}),
        ...(opportunity.autoExecute ? { autoExecute: true } : {}),
      })
    })
  }

  // ── Terminal errors ────────────────────────────────────────────────────────
  if (isTerminal && cur.windowText !== prev.windowText) {
    const errorMatch = cur.windowText.match(
      /(Error:|error TS\d+|ENOENT|ECONNREFUSED|TypeError|ReferenceError|SyntaxError|Traceback|Exception:|FAILED|✗ \d+ (test|failing))/
    )
    if (errorMatch) {
      schedule("terminal_error", 800, async () => {
        const insight = await quickInsight(
          `Terminal error detected:\n\n${cur.windowText.slice(-2000)}\n\nIn one clear sentence, what's the error and what should be done?`,
          `There's an error in the terminal: "${cur.windowText.slice(-500)}". Read it, diagnose the root cause, and fix it or give the exact fix.`
        )
        if (insight) fire({ topic: "terminal_error", ...insight, urgency: "high", requiresConfirmation: false })
      })
    }
  }

  // ── Build / test failures ────────────────────────────────────────────────
  const failureRx = /\b(build failed|FAILED|compilation failed|✗ \d+|test.*failed|error TS\d{4})\b/i
  if (failureRx.test(cur.windowText) && !failureRx.test(prev.windowText)) {
    schedule("build_failure", 600, async () => {
      const insight = await quickInsight(
        `Build/test output:\n\n${cur.windowText.slice(-3000)}\n\nOne sentence: what failed and why?`,
        `Build or tests just failed. Content:\n${cur.windowText.slice(-3000)}\nFind the root cause and fix it.`
      )
      if (insight) fire({ topic: "build_failure", ...insight, urgency: "high", requiresConfirmation: false })
    })
  }

  // ── Selected text changed (pre-compute explanation) ──────────────────────
  if (cur.selectedText && cur.selectedText !== prev.selectedText && cur.selectedText.length > 40) {
    schedule("selection", 600, async () => {
      const insight = await quickInsight(
        `User selected: "${cur.selectedText.slice(0, 600)}"\nApp: ${cur.focusedApp} | ${cur.windowTitle}\n\nIn one sentence, what is this and is there anything immediately useful to know?`,
      )
      if (insight) fire({ topic: "selection", ...insight, urgency: "low", requiresConfirmation: false })
    })
  }

  // ── New GitHub PR opened ─────────────────────────────────────────────────
  if (isBrowser && cur.activeUrl !== prev.activeUrl) {
    if (/github\.com\/.+\/pull\/\d+/.test(cur.activeUrl)) {
      schedule("github_pr", 2000, async () => {
        const insight = await quickInsight(
          `User opened GitHub PR: ${cur.activeUrl}\nTitle: ${cur.windowTitle}\n\nOne sentence: what does this PR do?`,
          `Read the PR at ${cur.activeUrl} and give a one-paragraph summary: what it does, any concerns.`
        )
        if (insight) fire({ topic: "github_pr", ...insight, urgency: "low", requiresConfirmation: false })
      })
    }

    // Error page in browser
    if (/\b(404|500|error|not found|failed to fetch)\b/i.test(cur.windowTitle)) {
      schedule("error_page", 500, async () => {
        const insight = await quickInsight(
          `User hit error page: ${cur.activeUrl}\nTitle: ${cur.windowTitle}\n\nOne sentence: what's wrong and how to fix it?`,
        )
        if (insight) fire({ topic: "error_page", ...insight, urgency: "medium", requiresConfirmation: false })
      })
    }
  }

  // ── Clipboard has code/URL that changed significantly ────────────────────
  if (cur.clipboard && cur.clipboard !== prev.clipboard && cur.clipboard.length > 100) {
    const isCode = /function |const |import |class |def |SELECT |INSERT /.test(cur.clipboard)
    const isUrl  = /^https?:\/\//.test(cur.clipboard.trim())
    if (isCode && isEditor) {
      schedule("clipboard_code", 1000, async () => {
        const insight = await quickInsight(
          `User copied code:\n${cur.clipboard.slice(0, 800)}\n\nOne sentence: what does this do?`
        )
        if (insight) fire({ topic: "clipboard_code", ...insight, urgency: "low", requiresConfirmation: false })
      })
    } else if (isUrl) {
      schedule("clipboard_url", 1500, async () => {
        const insight = await quickInsight(
          `User copied URL: ${cur.clipboard.trim().slice(0, 300)}\n\nOne sentence: what is this?`
        )
        if (insight) fire({ topic: "clipboard_url", ...insight, urgency: "low", requiresConfirmation: false })
      })
    }
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function schedule(topic: string, delayMs: number, fn: () => Promise<void>): void {
  const existing = _debounce.get(topic)
  if (existing) clearTimeout(existing)
  const t = setTimeout(async () => {
    _debounce.delete(topic)
    const cooldown = TOPIC_COOLDOWN[topic] ?? TOPIC_COOLDOWN["default"]!
    const last = _fired.get(topic) ?? 0
    if (Date.now() - last < cooldown) return
    try { await fn() } catch {}
  }, delayMs)
  _debounce.set(topic, t)
}

function fire(r: Reaction): void {
  const verdict = evaluateProactiveQuality(r)
  if (!verdict.approved) {
    console.log(`[reactor] Suppressed [${r.topic}]: ${verdict.reason}`)
    return
  }
  _fired.set(r.topic, Date.now())
  _cb?.({ ...r, confidence: verdict.score })
}

// Lightweight insight generator — one model call, one sentence back.
// agentPrompt is what the full agent would run if the user says "yes".
async function quickInsight(
  analysisPrompt: string,
  agentPrompt?: string
): Promise<{ text: string; agentPrompt?: string } | null> {
  const ctx = formatContextForPrompt()
  const awareness = getAwarenessContext()
  const contextParts = [
    ctx,
    awareness ? `[What user is working on]\n${awareness}` : "",
    analysisPrompt,
  ].filter(Boolean)
  const fullPrompt = contextParts.join("\n\n")

  try {
    const provider = getProvider(config.defaultModel)
    let raw = ""
    for await (const chunk of provider.chat(
      [{ role: "user", content: fullPrompt }],
      {
        model: config.defaultModel,
        systemPrompt: "You are a silent AI co-pilot. Output ONLY the insight — one direct sentence, no prefix, no filler. If there's nothing genuinely useful to say, output exactly: SKIP",
        maxTokens: 80,
        temperature: 0,
      }
    )) {
      if (chunk.type === "text") raw += chunk.delta
    }

    const text = raw.trim()
    if (!text || text === "SKIP" || text.length < 5) return null
    return { text, ...(agentPrompt ? { agentPrompt } : {}) }
  } catch {
    return null
  }
}
