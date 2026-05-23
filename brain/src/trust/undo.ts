// Undo system — keeps rollback payloads for medium-risk actions.
// Shell-side undo (mouse clicks, typed text) can't be undone — only tool-level.
import fs from "node:fs/promises"
import type { UndoPayload, ToolResult } from "../../../protocol/types.js"

export interface UndoRecord {
  auditId: string
  toolName: string
  payload: UndoPayload
  timestamp: number
}

const undoStack: UndoRecord[] = []
const MAX_UNDO = 20

export function pushUndo(auditId: string, toolName: string, payload: UndoPayload): void {
  undoStack.push({ auditId, toolName, payload, timestamp: Date.now() })
  if (undoStack.length > MAX_UNDO) undoStack.shift()
}

export function peekUndo(): UndoRecord | undefined {
  return undoStack[undoStack.length - 1]
}

export async function executeUndo(auditId?: string): Promise<ToolResult> {
  const record = auditId
    ? undoStack.find((r) => r.auditId === auditId)
    : undoStack.pop()

  if (!record) return { success: false, error: "Nothing to undo." }

  try {
    switch (record.payload.type) {
      case "file_write": {
        const { path, previousContent } = record.payload.data as {
          path: string
          previousContent: string | null
        }
        if (previousContent === null) {
          await fs.rm(path, { force: true })
        } else {
          await fs.writeFile(path, previousContent, "utf8")
        }
        return { success: true, data: `Undid write to ${path}` }
      }

      case "file_delete": {
        const { path, content } = record.payload.data as {
          path: string
          content: string
        }
        await fs.writeFile(path, content, "utf8")
        return { success: true, data: `Restored ${path}` }
      }

      case "clipboard": {
        // Clipboard undo is best-effort — shell handles actual clipboard
        return { success: true, data: record.payload.data as string }
      }

      default:
        return { success: false, error: "Unknown undo type" }
    }
  } catch (err) {
    return { success: false, error: String(err) }
  }
}
