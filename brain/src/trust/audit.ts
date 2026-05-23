// Audit log — every action Marrow takes is recorded here.
// Shells can query this to show the user what Marrow did.
// Undo payloads are stored here for medium-risk actions.
import { v4 as uuidv4 } from "uuid"
import type { AuditEntry, ToolResult, RiskLevel } from "../../../protocol/types.js"
import { recordAuditEntry } from "../spine/db.js"

const MAX_ENTRIES = 1000
const log: AuditEntry[] = []

export function recordAction(params: {
  sessionId: string
  toolName: string
  input: Record<string, unknown>
  result: ToolResult
  risk: RiskLevel
}): AuditEntry {
  const entry: AuditEntry = {
    id: uuidv4(),
    timestamp: Date.now(),
    sessionId: params.sessionId,
    toolName: params.toolName,
    input: params.input,
    result: params.result,
    risk: params.risk,
    undoAvailable: !!params.result.undoPayload,
  }

  log.push(entry)
  if (log.length > MAX_ENTRIES) log.shift()
  recordAuditEntry({
    id: entry.id,
    timestamp: entry.timestamp,
    sessionId: entry.sessionId,
    toolName: entry.toolName,
    input: entry.input,
    result: entry.result,
    risk: entry.risk,
    undoAvailable: entry.undoAvailable,
  })

  return entry
}

export function getRecentActions(sessionId?: string, limit = 50): AuditEntry[] {
  const entries = sessionId ? log.filter((e) => e.sessionId === sessionId) : log
  return entries.slice(-limit)
}

export function getActionById(id: string): AuditEntry | undefined {
  return log.find((e) => e.id === id)
}

export function getUndoableActions(sessionId: string): AuditEntry[] {
  return log.filter((e) => e.sessionId === sessionId && e.undoAvailable)
}

export function formatAuditSummary(sessionId: string): string {
  const today = Date.now() - 24 * 60 * 60 * 1000
  const recent = log.filter((e) => e.sessionId === sessionId && e.timestamp > today)

  if (recent.length === 0) return "No actions recorded today."

  const counts = recent.reduce<Record<string, number>>((acc, e) => {
    acc[e.toolName] = (acc[e.toolName] ?? 0) + 1
    return acc
  }, {})

  return Object.entries(counts)
    .map(([tool, count]) => `${tool}: ${count}×`)
    .join(", ")
}
