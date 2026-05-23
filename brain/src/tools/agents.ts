import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import {
  collectAgentResults,
  getAgentTaskView,
  injectAgentInput,
  listAgentTaskViews,
  resumeAgentTask,
  spawnAgentBatch,
  spawnAgentTask,
  stopAgentTask,
  type AgentTaskView,
} from "../tasks/agents.js"
import { config } from "../config.js"

let agentSessionId = "default"
let agentModel = config.agentModel || config.defaultModel

export function setAgentToolContext(sessionId: string, model: string): void {
  agentSessionId = sessionId
  agentModel = model || config.agentModel || config.defaultModel
}

export const agentToolDefinitions: ToolDefinition[] = [
  {
    name: "agent_spawn",
    description:
      "Spawn a persistent background subagent for one bounded subtask. Use for parallel research, code investigation, verification, drafting, or any independent slice of a larger goal.",
    parameters: {
      type: "object",
      properties: {
        objective: { type: "string", description: "Specific objective for this subagent" },
        role: { type: "string", description: "Worker role, e.g. researcher, verifier, coder, critic, planner" },
        context: { type: "string", description: "Relevant context, constraints, files, expected output, and sibling work" },
        parentId: { type: "string", description: "Optional parent/group id for collecting child results" },
        priority: { type: "number", description: "Priority from -10 to 10" },
      },
      required: ["objective"],
    },
  },
  {
    name: "agent_batch",
    description:
      "Spawn multiple persistent subagents at once for parallel independent tasks. Returns ids immediately; use agent_collect or agent_status to supervise.",
    parameters: {
      type: "object",
      properties: {
        parentId: { type: "string", description: "Optional group id. Use a short stable parent id for this fan-out." },
        context: { type: "string", description: "Shared context for all workers" },
        tasks: {
          type: "array",
          items: { type: "object" },
          description: "Array of objects: { objective, role?, context?, priority? }",
        },
      },
      required: ["tasks"],
    },
  },
  {
    name: "agent_status",
    description: "Inspect one subagent by id or id prefix, including status, result, tools, blockers, and timestamps.",
    parameters: {
      type: "object",
      properties: {
        agentId: { type: "string", description: "Subagent id or prefix" },
      },
      required: ["agentId"],
    },
  },
  {
    name: "agent_list",
    description: "List recent subagents. Filter by parentId, status, or current session.",
    parameters: {
      type: "object",
      properties: {
        parentId: { type: "string" },
        status: { type: "string", enum: ["queued", "running", "done", "failed", "stopped", "interrupted", "needs_input"] },
        sessionOnly: { type: "boolean", description: "Only list subagents for this chat/session" },
        limit: { type: "number" },
      },
      required: [],
    },
  },
  {
    name: "agent_stop",
    description: "Stop a queued or running subagent by id or prefix.",
    parameters: {
      type: "object",
      properties: {
        agentId: { type: "string" },
      },
      required: ["agentId"],
    },
  },
  {
    name: "agent_resume",
    description: "Resume a stopped, interrupted, failed, or needs-input subagent by id or prefix.",
    parameters: {
      type: "object",
      properties: {
        agentId: { type: "string" },
      },
      required: ["agentId"],
    },
  },
  {
    name: "agent_collect",
    description:
      "Collect and summarize all child subagents for a parent/group id. Use after fan-out to aggregate evidence and next actions.",
    parameters: {
      type: "object",
      properties: {
        parentId: { type: "string" },
        limit: { type: "number" },
      },
      required: ["parentId"],
    },
  },
  {
    name: "agent_send",
    description:
      "Inject a message, user input, credential answer, or correction into a subagent that is in needs_input, stopped, or failed state. Re-queues the agent with the injected context so it can continue from where it stopped.",
    parameters: {
      type: "object",
      properties: {
        agentId: { type: "string", description: "Subagent id or id prefix" },
        message: { type: "string", description: "The input, answer, credential, approval confirmation, or correction to inject" },
      },
      required: ["agentId", "message"],
    },
  },
  {
    name: "delegate_task",
    description:
      "Compatibility alias for agent_spawn. Spawn an isolated persistent background subagent for a subtask. Returns task_id immediately.",
    parameters: {
      type: "object",
      properties: {
        task: { type: "string" },
        context: { type: "string" },
        parentId: { type: "string" },
      },
      required: ["task"],
    },
  },
  {
    name: "check_delegate",
    description: "Compatibility alias for agent_status. Check the status and result of a delegated subagent task.",
    parameters: {
      type: "object",
      properties: {
        task_id: { type: "string" },
      },
      required: ["task_id"],
    },
  },
]

export async function executeAgentTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  if (name === "agent_spawn" || name === "delegate_task") {
    const objective = String(input[name === "delegate_task" ? "task" : "objective"] ?? "").trim()
    if (!objective) return { success: false, error: `${name} requires an objective/task` }
    const task = await spawnAgentTask({
      objective,
      role: String(input["role"] ?? "worker"),
      context: String(input["context"] ?? ""),
      parentId: String(input["parentId"] ?? ""),
      sessionId: agentSessionId,
      model: agentModel,
      priority: Number(input["priority"] ?? 0),
      history: [],
    })
    return {
      success: true,
      data: {
        agent_id: task.id,
        task_id: task.id,
        status: task.status,
        role: task.role,
        objective: task.objective,
        parentId: task.parentId,
        note: "Subagent queued/running in background. Use agent_status/check_delegate or agent_collect for results.",
      },
    }
  }

  if (name === "agent_batch") {
    const rawTasks = Array.isArray(input["tasks"]) ? input["tasks"] : []
    const parentId = String(input["parentId"] ?? "").trim() || `batch-${Date.now().toString(36)}`
    const tasks = await spawnAgentBatch({
      tasks: rawTasks.map(normalizeBatchTask),
      context: String(input["context"] ?? ""),
      parentId,
      sessionId: agentSessionId,
      model: agentModel,
      history: [],
    })
    return {
      success: true,
      data: {
        parentId,
        agents: tasks.map(compactTask),
        total: tasks.length,
      },
    }
  }

  if (name === "agent_status" || name === "check_delegate") {
    const id = String(input[name === "check_delegate" ? "task_id" : "agentId"] ?? "")
    if (!id) return { success: false, error: `${name} requires an agent id` }
    const task = getAgentTaskView(id)
    return task ? { success: true, data: detailedTask(task) } : { success: false, error: "Subagent not found: " + id }
  }

  if (name === "agent_list") {
    const opts: Parameters<typeof listAgentTaskViews>[0] = {
      limit: Math.max(1, Math.min(500, Number(input["limit"] ?? 50))),
    }
    const parentId = String(input["parentId"] ?? "")
    const status = normalizeStatus(input["status"])
    if (parentId) opts.parentId = parentId
    if (status) opts.status = status
    if (input["sessionOnly"] === true) opts.sessionId = agentSessionId
    const tasks = listAgentTaskViews(opts)
    return { success: true, data: { agents: tasks.map(compactTask), total: tasks.length } }
  }

  if (name === "agent_send") {
    const id = String(input["agentId"] ?? "")
    const message = String(input["message"] ?? "").trim()
    if (!id) return { success: false, error: "agent_send requires agentId" }
    if (!message) return { success: false, error: "agent_send requires message" }
    const task = await injectAgentInput(id, message)
    return task
      ? { success: true, data: { ...compactTask(task), injected: message, note: "Agent re-queued with injected input." } }
      : { success: false, error: "Subagent not found: " + id }
  }

  if (name === "agent_stop") {
    const id = String(input["agentId"] ?? "")
    const task = stopAgentTask(id)
    return task ? { success: true, data: detailedTask(task) } : { success: false, error: "Subagent not found: " + id }
  }

  if (name === "agent_resume") {
    const id = String(input["agentId"] ?? "")
    const task = await resumeAgentTask(id)
    return task ? { success: true, data: detailedTask(task) } : { success: false, error: "Subagent not found: " + id }
  }

  if (name === "agent_collect") {
    const parentId = String(input["parentId"] ?? "")
    if (!parentId) return { success: false, error: "agent_collect requires parentId" }
    return { success: true, data: collectAgentResults(parentId, Math.max(1, Math.min(500, Number(input["limit"] ?? 50)))) }
  }

  return { success: false, error: "Unknown agent tool: " + name }
}

function normalizeBatchTask(value: unknown): string | { objective: string; role?: string; context?: string; priority?: number } {
  if (typeof value === "string") return value
  if (!value || typeof value !== "object") return ""
  const obj = value as Record<string, unknown>
  const task: { objective: string; role?: string; context?: string; priority?: number } = {
    objective: String(obj["objective"] ?? obj["task"] ?? ""),
    priority: Number(obj["priority"] ?? 0),
  }
  if (obj["role"]) task.role = String(obj["role"])
  if (obj["context"]) task.context = String(obj["context"])
  return task
}

function normalizeStatus(value: unknown): AgentTaskView["status"] | undefined {
  const status = String(value ?? "")
  return ["queued", "running", "done", "failed", "stopped", "interrupted", "needs_input"].includes(status)
    ? status as AgentTaskView["status"]
    : undefined
}

function compactTask(task: AgentTaskView): Record<string, unknown> {
  return {
    id: task.id,
    shortId: task.id.slice(0, 8),
    status: task.status,
    role: task.role,
    objective: task.objective,
    parentId: task.parentId,
    steps: task.steps,
    updatedAt: new Date(task.updatedTs).toISOString(),
    ...(task.result ? { resultPreview: trim(task.result, 500) } : {}),
    ...(task.error ? { error: task.error } : {}),
    ...(task.blockers.length > 0 ? { blockers: task.blockers } : {}),
  }
}

function detailedTask(task: AgentTaskView): Record<string, unknown> {
  return {
    ...compactTask(task),
    createdAt: new Date(task.ts).toISOString(),
    startedAt: task.startedAt ? new Date(task.startedAt).toISOString() : "",
    completedAt: task.completedAt ? new Date(task.completedAt).toISOString() : "",
    lastHeartbeatAt: task.lastHeartbeatAt ? new Date(task.lastHeartbeatAt).toISOString() : "",
    model: task.model,
    context: task.context,
    result: task.result,
    toolsUsed: task.toolsUsed,
    evidence: task.evidence,
    resumable: task.resumable,
  }
}

function trim(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + `...[truncated ${text.length - max} chars]` : text
}
