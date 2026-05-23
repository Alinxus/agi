import {
  createAgentTask,
  getAgentTask,
  getSpineScorecard,
  listAgentTasks,
  markInterruptedAgentTasks,
  updateAgentTask,
} from "../spine/db.js"
import { agentToolDefinitions } from "../tools/agents.js"
import { getToolCatalogMarkdown, selectToolDefinitions } from "../tools/index.js"

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error("FAIL:", msg)
    process.exitCode = 1
  } else {
    console.log("PASS:", msg)
  }
}

const names = new Set(agentToolDefinitions.map((tool) => tool.name))
for (const name of ["agent_spawn", "agent_batch", "agent_status", "agent_list", "agent_stop", "agent_resume", "agent_collect", "delegate_task", "check_delegate"]) {
  assert(names.has(name), `tool exists: ${name}`)
}

const selected = new Set(selectToolDefinitions("split this code audit into parallel subagents and collect results").map((tool) => tool.name))
assert(selected.has("agent_spawn") || selected.has("agent_batch"), "tool selector includes subagent spawn tools for parallel work")
assert(selected.has("agent_collect") || selected.has("agent_status"), "tool selector includes supervision tools for parallel work")

const catalog = getToolCatalogMarkdown()
assert(catalog.includes("agent_spawn"), "tool catalog advertises agent_spawn")
assert(catalog.includes("agent_collect"), "tool catalog advertises agent_collect")

const id = createAgentTask({
  parentId: "eval-parent",
  sessionId: "eval-session",
  role: "verifier",
  objective: "Verify the multi-agent task spine can persist records.",
  context: "eval",
  status: "running",
  model: "eval-model",
  priority: 1,
  steps: 0,
  result: "",
  error: "",
  toolsUsed: [],
  evidence: {},
  blockers: [],
  resumable: true,
})

updateAgentTask(id, {
  steps: 2,
  toolsUsed: ["agent_status"],
  result: "Result: persisted.\nEvidence: record read back.",
  status: "done",
  completedAt: Date.now(),
  evidence: { readBack: true },
})

const task = getAgentTask(id)
assert(Boolean(task), "agent task can be read back")
assert(task?.status === "done", "agent task status updates")
assert(task?.toolsUsed.includes("agent_status") === true, "agent task stores tools used")
assert(listAgentTasks({ parentId: "eval-parent", limit: 5 }).some((row) => row.id === id), "agent tasks can be listed by parent")

const interruptedId = createAgentTask({
  parentId: "eval-parent",
  sessionId: "eval-session",
  role: "worker",
  objective: "Be marked interrupted by recovery.",
  context: "eval",
  status: "queued",
  model: "eval-model",
  priority: 0,
  steps: 0,
  result: "",
  error: "",
  toolsUsed: [],
  evidence: {},
  blockers: [],
  resumable: true,
})
const changed = markInterruptedAgentTasks()
const interrupted = getAgentTask(interruptedId)
assert(changed >= 1, "recovery marks queued/running subagents")
assert(interrupted?.status === "interrupted", "interrupted subagent has interrupted status")

const scorecard = getSpineScorecard()
assert(Number(scorecard["agent_tasks"] ?? 0) >= 2, "scorecard counts agent tasks")

if (!process.exitCode) console.log("Multi-agent eval passed.")
