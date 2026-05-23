// Background task runner — executes agent loops for delegated tasks.
// Runs in the same process but non-blocking via async.
import { createTask, updateTask, onTaskUpdate, type Task } from "./queue.js"
import { AgentLoop } from "../agent/loop.js"
import type { Message } from "../../../protocol/types.js"

export interface RunOptions {
  sessionId: string
  model: string
  history: Message[]
  onNotify: (task: Task, message: string) => void
  onChunk?: (delta: string) => void
}

export async function runBackgroundTask(
  description: string,
  opts: RunOptions
): Promise<Task> {
  const task = createTask(description, opts.sessionId)
  updateTask(task.id, { status: "running" })

  const loop = new AgentLoop({
    model: opts.model,
    history: opts.history,
    sessionId: opts.sessionId,
    ...(opts.onChunk ? { onChunk: opts.onChunk } : {}),
  })

  // Run async — don't await, caller gets task reference immediately
  loop
    .run(description)
    .then((result) => {
      const done = updateTask(task.id, {
        status: "done",
        result: result.finalText,
      })
      if (done) opts.onNotify(done, result.finalText)
    })
    .catch((err) => {
      const failed = updateTask(task.id, {
        status: "failed",
        error: String(err),
      })
      if (failed) opts.onNotify(failed, `Task failed: ${String(err)}`)
    })

  return task
}
