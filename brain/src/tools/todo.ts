// Per-session todo list - in-memory with persistence. Survives context compression.
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "fs"
import { join } from "path"
import { homedir } from "os"

const SESSIONS_DIR = join(homedir(), ".marrow", "sessions")

export interface TodoItem {
  id: string
  content: string
  status: "pending" | "in_progress" | "completed" | "cancelled"
}

interface TodoState {
  items: TodoItem[]
}

let _sessionId = "default"

export function setTodoSession(sessionId: string): void {
  _sessionId = sessionId
}

export function getTodoContext(): string {
  const state = loadTodo(_sessionId)
  if (state.items.length === 0) return ""
  const lines = state.items.map((t) => {
    const icon = t.status === "completed" ? "[x]" : t.status === "cancelled" ? "[-]" : t.status === "in_progress" ? "[>]" : "[ ]"
    return `  ${icon} ${t.id}: ${t.content}`
  })
  return `[Active todos]\n${lines.join("\n")}`
}

function todoPath(sessionId: string): string {
  return join(SESSIONS_DIR, sessionId, "todo.json")
}

function loadTodo(sessionId: string): TodoState {
  const p = todoPath(sessionId)
  if (!existsSync(p)) return { items: [] }
  try { return JSON.parse(readFileSync(p, "utf-8")) } catch { return { items: [] } }
}

function saveTodo(sessionId: string, state: TodoState): void {
  const dir = join(SESSIONS_DIR, sessionId)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(todoPath(sessionId), JSON.stringify(state, null, 2))
}

export const todoToolDefinitions: ToolDefinition[] = [
  {
    name: "todo",
    description: "Manage your task list for the current session. Use 'write' to set/update tasks, 'read' to see current state. Tasks persist through context compression. Always write a task list before starting a complex multi-step job.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["read", "write"], description: "read: show current todos. write: replace todo list." },
        todos: {
          type: "array",
          description: "Array of todo items. Each item: {id: string, content: string, status: 'pending'|'in_progress'|'completed'|'cancelled'}",
          items: { type: "object" },
        },
      },
      required: ["action"],
    },
  },
]

export async function executeTodoTool(_name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const action = input["action"] as string
  const state = loadTodo(_sessionId)

  if (action === "read") {
    if (state.items.length === 0) return { success: true, data: { todos: [], message: "No todos set" } }
    const completed = state.items.filter((t) => t.status === "completed").length
    return {
      success: true,
      data: {
        todos: state.items.map((t) => ({ id: t.id, content: t.content, status: t.status })),
        summary: `${completed}/${state.items.length} completed`,
      },
    }
  }

  if (action === "write") {
    const rawTodos = input["todos"]
    if (!Array.isArray(rawTodos)) return { success: false, error: "write requires 'todos' array" }
    const items: TodoItem[] = rawTodos.map((raw: unknown, i: number) => {
      const t = raw as Record<string, unknown>
      const rawStatus = String(t["status"] ?? "pending")
      return {
        id: String(t["id"] || `todo-${i + 1}`),
        content: String(t["content"] || ""),
        status: (["pending", "in_progress", "completed", "cancelled"].includes(rawStatus)
          ? rawStatus : "pending") as TodoItem["status"],
      }
    })
    saveTodo(_sessionId, { items })
    return { success: true, data: { todos: items.length, message: `Task list updated (${items.length} items)` } }
  }

  return { success: false, error: `Unknown todo action: ${action}` }
}
