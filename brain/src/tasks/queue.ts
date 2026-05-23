// Async task queue — user delegates a task, brain runs it in the background,
// notifies when done or when it needs input to continue.
import { v4 as uuidv4 } from "uuid"

export type TaskStatus = "queued" | "running" | "done" | "failed" | "needs_input"

export interface Task {
  id: string
  description: string
  status: TaskStatus
  result?: unknown
  error?: string
  createdAt: number
  updatedAt: number
  sessionId: string
}

export type TaskNotifyFn = (task: Task) => void

const tasks = new Map<string, Task>()
const notifiers = new Map<string, TaskNotifyFn>()

export function createTask(description: string, sessionId: string): Task {
  const task: Task = {
    id: uuidv4(),
    description,
    status: "queued",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    sessionId,
  }
  tasks.set(task.id, task)
  return task
}

export function updateTask(id: string, update: Partial<Task>): Task | null {
  const task = tasks.get(id)
  if (!task) return null
  const updated = { ...task, ...update, updatedAt: Date.now() }
  tasks.set(id, updated)

  const notify = notifiers.get(id)
  if (notify) notify(updated)

  return updated
}

export function getTask(id: string): Task | null {
  return tasks.get(id) ?? null
}

export function getTasksForSession(sessionId: string): Task[] {
  return [...tasks.values()].filter((t) => t.sessionId === sessionId)
}

export function onTaskUpdate(taskId: string, fn: TaskNotifyFn): void {
  notifiers.set(taskId, fn)
}

export function removeTaskNotifier(taskId: string): void {
  notifiers.delete(taskId)
}
