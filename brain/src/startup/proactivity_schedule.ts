// Scheduled proactivity loops — calendar and email awareness.
// Runs on a timer, independent of context signals.
// Fires into the same Reaction callback as the reactor.

import { executeCalendarTool } from "../tools/calendar.js"
import { executeEmailTool } from "../tools/email.js"
import { getProvider } from "../providers/index.js"
import { config } from "../config.js"
import type { Reaction } from "../context/reactor.js"

type ReactionCallback = (r: Reaction) => void
let _cb: ReactionCallback | null = null
let _started = false

const _firedMeeting = new Map<string, number>()  // eventId → last notified ms
const _firedEmail   = new Map<string, number>()  // email subject → last notified ms
let _lastEmailCheck = 0

export function startProactivitySchedule(cb: ReactionCallback): void {
  if (_started) { _cb = cb; return }
  _started = true
  _cb = cb

  // Meeting awareness: check every 5 minutes
  setInterval(() => { checkUpcomingMeetings().catch(() => {}) }, 5 * 60_000)
  // Email awareness: check every 45 minutes
  setInterval(() => { checkUnansweredEmail().catch(() => {}) }, 45 * 60_000)

  // Run once on startup after a short delay (let session settle)
  setTimeout(() => { checkUpcomingMeetings().catch(() => {}) }, 10_000)
  setTimeout(() => { checkUnansweredEmail().catch(() => {}) }, 15_000)
}

// ── Meeting awareness ─────────────────────────────────────────────────────────

async function checkUpcomingMeetings(): Promise<void> {
  if (!_cb) return

  try {
    const result = await executeCalendarTool("calendar_read", { days: 1 })
    if (!result.success || !result.data) return

    const data = result.data as { events?: Array<{ id?: string; title: string; start: string; end?: string; location?: string }> }
    if (!data.events || data.events.length === 0) return

    const now = Date.now()

    for (const event of data.events) {
      const startMs = new Date(event.start).getTime()
      const minsUntil = (startMs - now) / 60_000

      // Surface if starting within 20 minutes and not already notified in last hour
      if (minsUntil > 0 && minsUntil <= 20) {
        const key = event.id ?? event.title
        const lastFired = _firedMeeting.get(key) ?? 0
        if (now - lastFired < 60 * 60_000) continue  // already notified in last hour

        _firedMeeting.set(key, now)
        const minStr = Math.round(minsUntil) === 1 ? "1 minute" : `${Math.round(minsUntil)} minutes`
        const locStr = event.location ? ` (${event.location})` : ""
        const text = `Meeting in ${minStr}: ${event.title}${locStr}`

        _cb({
          topic: "upcoming_meeting",
          text,
          urgency: minsUntil <= 5 ? "high" : "medium",
          requiresConfirmation: false,
        })
      }
    }
  } catch { /* calendar not configured */ }
}

// ── Email awareness ───────────────────────────────────────────────────────────

async function checkUnansweredEmail(): Promise<void> {
  if (!_cb) return

  const now = Date.now()
  // Rate limit: only check if last check was > 30 min ago
  if (now - _lastEmailCheck < 30 * 60_000) return
  _lastEmailCheck = now

  try {
    const result = await executeEmailTool("email_read", { folder: "INBOX", limit: 30 })
    if (!result.success || !result.data) return

    const data = result.data as { emails?: Array<{ from: string; subject: string; date: string; isRead?: boolean }> }
    if (!data.emails) return

    // Find unread emails older than 3 hours
    const cutoffMs = now - 3 * 60 * 60_000
    const overdue = data.emails.filter(e => {
      if (e.isRead !== false) return false  // only unread
      const age = now - new Date(e.date).getTime()
      return age > 3 * 60 * 60_000 && age < 48 * 60 * 60_000  // 3-48h old
    })

    if (overdue.length === 0) return

    // Pick the most interesting one — synthesize via LLM
    const snippet = overdue.slice(0, 5)
      .map(e => `From: ${e.from}\nSubject: ${e.subject}\nReceived: ${new Date(e.date).toLocaleString()}`)
      .join("\n\n")

    const key = overdue.map(e => e.subject).join("|")
    const lastFired = _firedEmail.get(key) ?? 0
    if (now - lastFired < 4 * 60 * 60_000) return  // fire at most every 4h per batch

    const summary = await synthesizeEmailSummary(snippet, overdue.length)
    if (!summary) return

    _firedEmail.set(key, now)
    _cb({
      topic: "unanswered_email",
      text: summary,
      urgency: "low",
      requiresConfirmation: false,
      agentPrompt: `There are ${overdue.length} unread emails older than 3 hours. Read them and help the user reply to the most important one.`,
    })
  } catch { /* email not configured */ }
}

async function synthesizeEmailSummary(snippet: string, count: number): Promise<string | null> {
  try {
    const provider = getProvider(config.defaultModel)
    const prompt = `You have ${count} unread email(s) older than 3 hours:\n\n${snippet}\n\nIn one short sentence (under 80 chars), surface this — name the most important sender or topic. No filler. Just the fact.`
    let text = ""
    for await (const chunk of provider.chat(
      [{ role: "user", content: prompt }],
      { model: config.defaultModel, maxTokens: 60, temperature: 0 }
    )) {
      if (chunk.type === "text") text += chunk.delta
    }
    return text.trim() || null
  } catch {
    return null
  }
}
