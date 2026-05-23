import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import type { Json } from "../spine/db.js"
import { config } from "../config.js"
import {
  getOperatorRunView,
  injectOperatorInput,
  listOperatorRunViews,
  resumeOperatorRun,
  startOperatorRun,
  stopOperatorRun,
  operatorCheckpoint,
  type OperatorRunView,
} from "../tasks/operator.js"

let operatorSessionId = "default"
let operatorModel = config.agentModel || config.defaultModel

export function setOperatorToolContext(sessionId: string, model: string): void {
  operatorSessionId = sessionId
  operatorModel = model || config.agentModel || config.defaultModel
}

export const operatorToolDefinitions: ToolDefinition[] = [
  {
    name: "operator_start",
    description:
      "Start a persistent end-to-end Operator Mode run for a complex real-world computer task. Use when Marrow should inspect, act, recover from errors, cross shell/browser/UI/auth boundaries, verify, and report evidence without blocking chat.",
    parameters: {
      type: "object",
      properties: {
        goal: { type: "string", description: "End-to-end goal to accomplish" },
        context: { type: "string", description: "Extra context, constraints, repo/app path, approval notes, or user preferences" },
        mode: { type: "string", enum: ["stage_first", "local_only", "approval_gated"], description: "Autonomy posture" },
        sandbox: { type: "string", enum: ["auto", "none", "worktree", "tempdir"], description: "Preferred isolation strategy" },
        workspace: { type: "string", description: "Optional workspace path for artifacts/sandbox" },
      },
      required: ["goal"],
    },
  },
  {
    name: "operator_status",
    description: "Inspect an Operator Mode run by id or id prefix.",
    parameters: { type: "object", properties: { operatorId: { type: "string" } }, required: ["operatorId"] },
  },
  {
    name: "operator_list",
    description: "List recent Operator Mode runs.",
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["queued", "running", "done", "failed", "stopped", "interrupted", "needs_approval", "needs_input"] },
        sessionOnly: { type: "boolean" },
        limit: { type: "number" },
      },
      required: [],
    },
  },
  {
    name: "operator_stop",
    description: "Stop a running or queued Operator Mode run.",
    parameters: { type: "object", properties: { operatorId: { type: "string" } }, required: ["operatorId"] },
  },
  {
    name: "operator_resume",
    description: "Resume a stopped, interrupted, failed, needs-input, or needs-approval Operator Mode run.",
    parameters: { type: "object", properties: { operatorId: { type: "string" } }, required: ["operatorId"] },
  },
  {
    name: "operator_inject",
    description:
      "Send user input, credentials, approval confirmation, or a correction to a needs_input or needs_approval Operator run. Re-queues the run with the injected context so it can continue from the boundary it stopped at.",
    parameters: {
      type: "object",
      properties: {
        operatorId: { type: "string", description: "Operator run id or prefix" },
        message: { type: "string", description: "The input, approval, credential, device code, or correction to inject" },
      },
      required: ["operatorId", "message"],
    },
  },
  {
    name: "operator_checkpoint",
    description:
      "Update a running Operator Mode job with phase, status, evidence, blockers, and next actions. Use after major phases and at auth/approval boundaries.",
    parameters: {
      type: "object",
      properties: {
        operatorId: { type: "string" },
        phase: { type: "string", description: "inspect|plan|sandbox|native|browser|ui|verify|approval|blocked|done" },
        status: { type: "string", enum: ["queued", "running", "done", "failed", "stopped", "interrupted", "needs_approval", "needs_input"] },
        summary: { type: "string" },
        evidence: { type: "object" },
        blockers: { type: "array", items: { type: "string" } },
        nextActions: { type: "array", items: { type: "string" } },
        toolsUsed: { type: "array", items: { type: "string" } },
      },
      required: ["operatorId", "phase", "summary"],
    },
  },
]

export async function executeOperatorTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  if (name === "operator_start") {
    const goal = String(input["goal"] ?? "").trim()
    if (!goal) return { success: false, error: "operator_start requires goal" }
    const run = await startOperatorRun({
      goal,
      context: String(input["context"] ?? ""),
      sessionId: operatorSessionId,
      model: operatorModel,
      mode: normalizeMode(input["mode"]),
      sandbox: normalizeSandbox(input["sandbox"]),
      workspace: String(input["workspace"] ?? ""),
      history: [],
    })
    return {
      success: true,
      data: {
        operator_id: run.id,
        shortId: run.id.slice(0, 8),
        status: run.status,
        goal: run.goal,
        mode: run.mode,
        sandbox: run.sandbox,
        workspace: run.workspace,
        approvalBoundaries: run.approvalBoundaries,
        note: "Operator run queued/running in background. Use operator_status, operator_list, operator_stop, or operator_resume.",
      },
    }
  }

  if (name === "operator_status") {
    const id = String(input["operatorId"] ?? "")
    const run = getOperatorRunView(id)
    return run ? { success: true, data: detailedRun(run) } : { success: false, error: "Operator run not found: " + id }
  }

  if (name === "operator_list") {
    const status = normalizeStatus(input["status"])
    const opts: Parameters<typeof listOperatorRunViews>[0] = {
      limit: Math.max(1, Math.min(200, Number(input["limit"] ?? 30))),
    }
    if (status) opts.status = status
    if (input["sessionOnly"] === true) opts.sessionId = operatorSessionId
    const runs = listOperatorRunViews(opts)
    return { success: true, data: { operators: runs.map(compactRun), total: runs.length } }
  }

  if (name === "operator_stop") {
    const id = String(input["operatorId"] ?? "")
    const run = stopOperatorRun(id)
    return run ? { success: true, data: detailedRun(run) } : { success: false, error: "Operator run not found: " + id }
  }

  if (name === "operator_resume") {
    const id = String(input["operatorId"] ?? "")
    const run = await resumeOperatorRun(id)
    return run ? { success: true, data: detailedRun(run) } : { success: false, error: "Operator run not found: " + id }
  }

  if (name === "operator_inject") {
    const id = String(input["operatorId"] ?? "")
    const message = String(input["message"] ?? "").trim()
    if (!id) return { success: false, error: "operator_inject requires operatorId" }
    if (!message) return { success: false, error: "operator_inject requires message" }
    const run = await injectOperatorInput(id, message)
    return run
      ? { success: true, data: { ...compactRun(run), injected: message, note: "Operator re-queued with injected input." } }
      : { success: false, error: "Operator run not found: " + id }
  }

  if (name === "operator_checkpoint") {
    const id = String(input["operatorId"] ?? "")
    const status = normalizeStatus(input["status"])
    const checkpoint: Parameters<typeof operatorCheckpoint>[0] = {
      operatorId: id,
      phase: String(input["phase"] ?? ""),
      summary: String(input["summary"] ?? ""),
      evidence: normalizeJsonObject(input["evidence"]),
    }
    if (status) checkpoint.status = status
    if (Array.isArray(input["blockers"])) checkpoint.blockers = input["blockers"].map(String)
    if (Array.isArray(input["nextActions"])) checkpoint.nextActions = input["nextActions"].map(String)
    if (Array.isArray(input["toolsUsed"])) checkpoint.toolsUsed = input["toolsUsed"].map(String)
    const run = operatorCheckpoint(checkpoint)
    return run ? { success: true, data: detailedRun(run) } : { success: false, error: "Operator run not found: " + id }
  }

  return { success: false, error: "Unknown operator tool: " + name }
}

function normalizeJsonObject(value: unknown): Json {
  return toJson(value)
}

function toJson(value: unknown): Json {
  if (value === null) return null
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value
  if (Array.isArray(value)) return value.map(toJson)
  if (value && typeof value === "object") {
    const out: Record<string, Json> = {}
    for (const [key, child] of Object.entries(value)) out[key] = toJson(child)
    return out
  }
  return null
}

function normalizeMode(value: unknown): OperatorRunView["mode"] {
  const raw = String(value ?? "stage_first")
  return raw === "local_only" || raw === "approval_gated" || raw === "stage_first" ? raw : "stage_first"
}

function normalizeSandbox(value: unknown): OperatorRunView["sandbox"] {
  const raw = String(value ?? "auto")
  return raw === "none" || raw === "worktree" || raw === "tempdir" || raw === "auto" ? raw : "auto"
}

function normalizeStatus(value: unknown): OperatorRunView["status"] | undefined {
  const raw = String(value ?? "")
  return ["queued", "running", "done", "failed", "stopped", "interrupted", "needs_approval", "needs_input"].includes(raw)
    ? raw as OperatorRunView["status"]
    : undefined
}

function compactRun(run: OperatorRunView): Record<string, unknown> {
  return {
    id: run.id,
    shortId: run.id.slice(0, 8),
    status: run.status,
    goal: run.goal,
    mode: run.mode,
    sandbox: run.sandbox,
    steps: run.steps,
    updatedAt: new Date(run.updatedTs).toISOString(),
    ...(run.result ? { resultPreview: trim(run.result, 800) } : {}),
    ...(run.error ? { error: run.error } : {}),
    ...(run.blockers.length > 0 ? { blockers: run.blockers } : {}),
  }
}

function detailedRun(run: OperatorRunView): Record<string, unknown> {
  return {
    ...compactRun(run),
    createdAt: new Date(run.ts).toISOString(),
    startedAt: run.startedAt ? new Date(run.startedAt).toISOString() : "",
    completedAt: run.completedAt ? new Date(run.completedAt).toISOString() : "",
    lastHeartbeatAt: run.lastHeartbeatAt ? new Date(run.lastHeartbeatAt).toISOString() : "",
    model: run.model,
    context: run.context,
    workspace: run.workspace,
    strategy: run.strategy,
    approvalBoundaries: run.approvalBoundaries,
    spawnedAgentIds: run.spawnedAgentIds,
    missionIds: run.missionIds,
    result: run.result,
    evidence: run.evidence,
    toolsUsed: run.toolsUsed,
    resumable: run.resumable,
  }
}

function trim(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + `...[truncated ${text.length - max} chars]` : text
}
