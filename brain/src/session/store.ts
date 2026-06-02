// Persistent session store — conversations survive brain restarts.
// Primary: local JSON files at ~/.marrow/sessions/<id>.json (always works)
// Optional: RetainDB for cloud sync (set RETAINDB_API_KEY to enable)

import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from "fs"
import { join } from "path"
import { homedir } from "os"
import type { Message } from "../../../protocol/types.js"
import { config } from "../config.js"
import { messagesBytes, perfLog, stripImageParts } from "../perf.js"

const SESSIONS_DIR = join(homedir(), ".marrow", "sessions")

function ensureDir(): void {
  if (!existsSync(SESSIONS_DIR)) mkdirSync(SESSIONS_DIR, { recursive: true })
}

function localPath(sessionId: string): string {
  return join(SESSIONS_DIR, `${sessionId}.json`)
}

// ── Local file persistence (primary) ─────────────────────────────────────────

function loadLocal(sessionId: string): Message[] {
  try {
    const path = localPath(sessionId)
    if (!existsSync(path)) return []
    return stripImageParts(JSON.parse(readFileSync(path, "utf-8")) as Message[])
  } catch {
    return []
  }
}

function saveLocal(sessionId: string, messages: Message[]): void {
  try {
    ensureDir()
    // Keep last 200 messages per session to avoid unbounded growth
    const trimmed = stripImageParts(messages).slice(-200)
    writeFileSync(localPath(sessionId), JSON.stringify(trimmed))
    perfLog("session.save.local", {
      sessionId,
      messages: trimmed.length,
      bytes: messagesBytes(trimmed),
    })
  } catch (err) {
    console.error("[session] Failed to save locally:", err)
  }
}

// ── RetainDB (optional cloud sync) ──────────────────────────────────────────

async function retainRequest(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown
): Promise<unknown> {
  const res = await fetch(`${config.retainDbBaseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.retainDbApiKey}`,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  if (!res.ok) throw new Error(`RetainDB ${method} ${path} → ${res.status}`)
  return res.json()
}

async function loadRetain(sessionId: string): Promise<Message[] | null> {
  if (!config.retainDbApiKey) return null
  try {
    const result = await retainRequest("POST", "/search", {
      query: `session:${sessionId}`,
      limit: 1,
      filter: { tag: `session:${sessionId}` },
    })
    const records = result as Array<{ content: string }>
    if (records.length === 0) return null
    return JSON.parse(records[0]!.content) as Message[]
  } catch {
    return null
  }
}

async function saveRetain(sessionId: string, messages: Message[]): Promise<void> {
  if (!config.retainDbApiKey) return
  try {
    const trimmed = stripImageParts(messages).slice(-200)
    await retainRequest("POST", "/records", {
      content: JSON.stringify(trimmed),
      metadata: {
        tags: [`session:${sessionId}`],
        type: "session",
        sessionId,
        updatedAt: Date.now(),
      },
    })
  } catch {
    // Non-fatal — local file is the source of truth
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

export async function loadSession(sessionId: string): Promise<Message[]> {
  // Try RetainDB first (more recent), fall back to local
  const remote = await loadRetain(sessionId)
  if (remote) return stripImageParts(remote)
  return loadLocal(sessionId)
}

export async function saveSession(sessionId: string, messages: Message[]): Promise<void> {
  // Always save locally — fast and reliable
  saveLocal(sessionId, messages)
  // Also sync to RetainDB if configured (fire-and-forget)
  saveRetain(sessionId, messages).catch(() => {})
}

export async function appendMessage(sessionId: string, message: Message): Promise<Message[]> {
  const existing = await loadSession(sessionId)
  const updated = [...existing, message]
  await saveSession(sessionId, updated)
  return updated
}

// List all locally saved session IDs
export function listSessions(): string[] {
  try {
    ensureDir()
    return readdirSync(SESSIONS_DIR)
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.replace(".json", ""))
  } catch {
    return []
  }
}
