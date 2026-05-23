// Google Calendar integration via REST API (no googleapis SDK needed).
// Setup in ~/.marrow/.env:
//   GOOGLE_CALENDAR_CLIENT_ID=...
//   GOOGLE_CALENDAR_CLIENT_SECRET=...
//   GOOGLE_CALENDAR_REFRESH_TOKEN=...  ← get via: node dist/tools/calendar.js --setup
// Fallback: creates a .ics file and opens it with the system default calendar app.

import { execSync } from "child_process"
import { writeFileSync } from "fs"
import { tmpdir, homedir } from "os"
import { join } from "path"
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"

const TOKEN_URL = "https://oauth2.googleapis.com/token"
const CAL_BASE = "https://www.googleapis.com/calendar/v3"

function creds() {
  return {
    clientId:     process.env.GOOGLE_CALENDAR_CLIENT_ID ?? "",
    clientSecret: process.env.GOOGLE_CALENDAR_CLIENT_SECRET ?? "",
    refreshToken: process.env.GOOGLE_CALENDAR_REFRESH_TOKEN ?? "",
  }
}

async function getAccessToken(): Promise<string | null> {
  const { clientId, clientSecret, refreshToken } = creds()
  if (!clientId || !clientSecret || !refreshToken) return null

  try {
    const resp = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
    })
    if (!resp.ok) return null
    const data = await resp.json() as { access_token?: string }
    return data.access_token ?? null
  } catch {
    return null
  }
}

function formatEvent(event: Record<string, unknown>): string {
  const start = (event.start as Record<string, string> | undefined) ?? {}
  const dt = start.dateTime ?? start.date ?? "?"
  let formatted = dt
  try {
    if (dt.includes("T")) {
      formatted = new Date(dt).toLocaleString(undefined, {
        weekday: "short", month: "short", day: "numeric",
        hour: "2-digit", minute: "2-digit",
      })
    } else {
      formatted = new Date(dt).toLocaleDateString(undefined, {
        weekday: "short", month: "short", day: "numeric",
      }) + " (all-day)"
    }
  } catch {}
  return `${formatted} — ${event.summary ?? "(no title)"}`
}

function localTz(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

function createIcs(title: string, startIso: string, endIso: string, location: string, description: string): string {
  const fmt = (s: string) => s.replace(/[-:]/g, "").replace("T", "T").slice(0, 15)
  const uid = `${Date.now()}@marrow`
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Marrow//EN", "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTART:${fmt(startIso)}`,
    `DTEND:${fmt(endIso)}`,
    `SUMMARY:${title}`,
  ]
  if (location) lines.push(`LOCATION:${location}`)
  if (description) lines.push(`DESCRIPTION:${description}`)
  lines.push("END:VEVENT", "END:VCALENDAR")

  const path = join(tmpdir(), `marrow_${uid.slice(0, 8)}.ics`)
  writeFileSync(path, lines.join("\r\n") + "\r\n", "utf-8")

  const platform = process.platform
  try {
    if (platform === "win32") execSync(`start "" "${path}"`, { shell: "cmd.exe" })
    else if (platform === "darwin") execSync(`open "${path}"`)
    else execSync(`xdg-open "${path}"`)
    return `Calendar event '${title}' opened in your default calendar app for import.`
  } catch (e) {
    return `Created ICS at ${path} — open it to import. (${String(e)})`
  }
}

async function calendarRead(days: number): Promise<string> {
  const token = await getAccessToken()
  if (!token) return notConfiguredMsg()

  const now = new Date()
  const end = new Date(now.getTime() + days * 86_400_000)

  const url = `${CAL_BASE}/calendars/primary/events?` + new URLSearchParams({
    timeMin: now.toISOString(),
    timeMax: end.toISOString(),
    singleEvents: "true",
    orderBy: "startTime",
    maxResults: "20",
  })

  try {
    const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    if (!resp.ok) return `[calendar] API error: ${resp.status} ${resp.statusText}`
    const data = await resp.json() as { items?: Record<string, unknown>[] }
    const items = data.items ?? []
    if (!items.length) return `No events in the next ${days} day(s).`
    return items.map(formatEvent).join("\n")
  } catch (e) {
    return `[calendar] Fetch error: ${String(e)}`
  }
}

async function calendarCreateEvent(
  title: string,
  startIso: string,
  endIso: string,
  location: string,
  description: string,
): Promise<string> {
  const token = await getAccessToken()
  if (!token) return createIcs(title, startIso, endIso, location, description)

  const body: Record<string, unknown> = {
    summary: title,
    start: { dateTime: startIso, timeZone: localTz() },
    end:   { dateTime: endIso,   timeZone: localTz() },
  }
  if (location) body.location = location
  if (description) body.description = description

  try {
    const resp = await fetch(`${CAL_BASE}/calendars/primary/events`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
    if (!resp.ok) return `[calendar] Create error: ${resp.status} ${resp.statusText}`
    const created = await resp.json() as { htmlLink?: string }
    return `Event created: '${title}' at ${startIso}` + (created.htmlLink ? ` — ${created.htmlLink}` : "")
  } catch (e) {
    return `[calendar] Fetch error: ${String(e)}`
  }
}

function notConfiguredMsg(): string {
  return (
    "[calendar] Not configured. Set these in ~/.marrow/.env:\n" +
    "  GOOGLE_CALENDAR_CLIENT_ID=...\n" +
    "  GOOGLE_CALENDAR_CLIENT_SECRET=...\n" +
    "  GOOGLE_CALENDAR_REFRESH_TOKEN=...\n" +
    "Get credentials at console.cloud.google.com → APIs & Services → Calendar API → OAuth2 credentials."
  )
}

export const calendarToolDefinitions: ToolDefinition[] = [
  {
    name: "calendar_read",
    description: "Read upcoming calendar events from Google Calendar.",
    parameters: {
      type: "object",
      properties: {
        days: {
          type: "number",
          description: "How many days ahead to look (default: 1)",
        },
      },
      required: [],
    },
  },
  {
    name: "calendar_create_event",
    description: "Create a calendar event in Google Calendar.",
    parameters: {
      type: "object",
      properties: {
        title:       { type: "string", description: "Event title" },
        start_iso:   { type: "string", description: "Start datetime in ISO 8601 format, e.g. 2025-06-15T14:00:00" },
        end_iso:     { type: "string", description: "End datetime in ISO 8601 format" },
        location:    { type: "string", description: "Location (optional)" },
        description: { type: "string", description: "Event description (optional)" },
      },
      required: ["title", "start_iso", "end_iso"],
    },
  },
]

export async function executeCalendarTool(
  name: string,
  input: Record<string, unknown>
): Promise<ToolResult> {
  if (name === "calendar_read") {
    const days = typeof input.days === "number" ? input.days : 1
    const result = await calendarRead(days)
    return { success: true, data: { events: result } }
  }

  if (name === "calendar_create_event") {
    const result = await calendarCreateEvent(
      input.title as string,
      input.start_iso as string,
      input.end_iso as string,
      (input.location as string | undefined) ?? "",
      (input.description as string | undefined) ?? "",
    )
    return { success: true, data: { result } }
  }

  return { success: false, error: `Unknown calendar tool: ${name}` }
}
