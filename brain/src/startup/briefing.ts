// Morning briefing — fires on the first session connection each day.
// Reads calendar, email, world model, and session awareness.
// Synthesizes a concise brief of what's happening and surfaces it proactively.
// This is what makes Marrow useful on day 1 for anyone, not just developers.

import { getProvider } from "../providers/index.js"
import { config } from "../config.js"
import { executeCalendarTool } from "../tools/calendar.js"
import { executeEmailTool } from "../tools/email.js"
import { getWorldContext } from "../tools/index.js"
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "fs"
import { join } from "path"
import { homedir } from "os"

const LAST_BRIEFING_PATH = join(homedir(), ".marrow", "last_briefing.json")

function getLastBriefingDate(): string {
  try {
    if (existsSync(LAST_BRIEFING_PATH)) {
      const data = JSON.parse(readFileSync(LAST_BRIEFING_PATH, "utf-8")) as { date: string }
      return data.date
    }
  } catch { /* ignore */ }
  return ""
}

function markBriefingDone(): void {
  try {
    const dir = join(homedir(), ".marrow")
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    writeFileSync(LAST_BRIEFING_PATH, JSON.stringify({ date: new Date().toDateString() }))
  } catch { /* ignore */ }
}

export function shouldRunBriefing(): boolean {
  return getLastBriefingDate() !== new Date().toDateString()
}

export async function generateBriefing(): Promise<string | null> {
  markBriefingDone()

  const sections: string[] = []

  // Calendar — what's happening today
  try {
    const calResult = await executeCalendarTool("calendar_read", { days: 1 })
    if (calResult.success && calResult.data) {
      const events = calResult.data as { events?: Array<{ title: string; start: string; location?: string }> }
      if (events.events && events.events.length > 0) {
        const eventLines = events.events
          .slice(0, 5)
          .map(e => `• ${e.title} at ${new Date(e.start).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}${e.location ? ` (${e.location})` : ""}`)
          .join("\n")
        sections.push(`CALENDAR TODAY:\n${eventLines}`)
      } else {
        sections.push("CALENDAR TODAY: No meetings scheduled.")
      }
    }
  } catch { /* calendar not configured — skip */ }

  // Email — unread important messages
  try {
    const emailResult = await executeEmailTool("email_read", { folder: "INBOX", limit: 20 })
    if (emailResult.success && emailResult.data) {
      const emails = emailResult.data as { emails?: Array<{ from: string; subject: string; date: string; isRead?: boolean }> }
      if (emails.emails) {
        const unread = emails.emails.filter(e => e.isRead === false).slice(0, 5)
        if (unread.length > 0) {
          const emailLines = unread
            .map(e => `• From ${e.from}: "${e.subject}"`)
            .join("\n")
          sections.push(`UNREAD EMAIL (${unread.length}):\n${emailLines}`)
        }
      }
    }
  } catch { /* email not configured — skip */ }

  // World model — active projects and goals
  const worldCtx = getWorldContext()
  if (worldCtx) {
    sections.push(`KNOWN CONTEXT:\n${worldCtx.slice(0, 400)}`)
  }

  if (sections.length === 0) return null

  const now = new Date()
  const timeOfDay = now.getHours() < 12 ? "morning" : now.getHours() < 17 ? "afternoon" : "evening"
  const dateStr = now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })

  const prompt = `You are Marrow, a personal AGI. It's ${timeOfDay} on ${dateStr}.
Based on the following information, give a brief, direct, useful daily briefing. Be conversational — like a smart assistant who already knows the user. No headers. No bullet points. Just 2-4 natural sentences covering what matters.

${sections.join("\n\n")}

If there are upcoming meetings, lead with those. If there's important unread email, mention it. If you know what projects they're working on, tie it together. Don't pad. Don't say "Here's your briefing." Just say what's useful.`

  try {
    const provider = getProvider(config.defaultModel)
    let text = ""
    for await (const chunk of provider.chat(
      [{ role: "user", content: prompt }],
      { model: config.defaultModel, maxTokens: 200, temperature: 0.3 }
    )) {
      if (chunk.type === "text") text += chunk.delta
    }
    return text.trim() || null
  } catch {
    return null
  }
}
