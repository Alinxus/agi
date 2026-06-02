import { classifyActionOutcome, type AutonomyTier } from "../trust/autonomy.js"
import type { ActionContractRecord } from "../spine/db.js"
import type { RiskLevel, ToolResult, ActionResultEnvelope } from "../../../protocol/types.js"

export interface ActionSharedState {
  lastTool: string
  lastRisk: RiskLevel
  lastTier: AutonomyTier
  lastSuccess: boolean
  lastError: string
  lastArtifactPath: string
  lastReadPath: string
  lastWrittenPath: string
  lastCommand: string
  lastUrl: string
  lastVerificationStatus: ActionResultEnvelope["verification"]["status"]
  actionCount: number
  updatedAt: number
}

const actionState: ActionSharedState = {
  lastTool: "",
  lastRisk: "low",
  lastTier: "observe",
  lastSuccess: true,
  lastError: "",
  lastArtifactPath: "",
  lastReadPath: "",
  lastWrittenPath: "",
  lastCommand: "",
  lastUrl: "",
  lastVerificationStatus: "needs_verification",
  actionCount: 0,
  updatedAt: 0,
}

export function getActionContract(toolName: string, risk: RiskLevel): ActionContractRecord {
  return {
    toolName,
    preconditions: inferPreconditions(toolName),
    sideEffects: inferSideEffects(toolName),
    requiresNetwork: inferRequiresNetwork(toolName),
    externalParty: inferExternalParty(toolName),
    riskTier: risk,
    undoStrategy: inferUndoStrategy(toolName, risk),
    verificationStrategy: inferVerificationStrategy(toolName),
  }
}

export function wrapToolResult(input: {
  toolName: string
  toolInput: Record<string, unknown>
  risk: RiskLevel
  result: ToolResult
  startedAt: number
  completedAt?: number
}): ToolResult {
  if (input.result.action) return input.result
  const completedAt = input.completedAt ?? Date.now()
  const contract = getActionContract(input.toolName, input.risk)
  const outcome = classifyActionOutcome(input.toolName, input.toolInput)
  const effects = inferRuntimeEffects(input.toolName, input.toolInput, input.result)
  const verification = verifyToolResult(input.toolName, input.toolInput, input.result, contract)
  const sharedState = updateActionState({
    toolName: input.toolName,
    input: input.toolInput,
    risk: input.risk,
    tier: outcome.tier,
    result: input.result,
    verificationStatus: verification.status,
  })

  return {
    ...input.result,
    action: {
      toolName: input.toolName,
      inputHash: stableHash(input.toolInput),
      risk: input.risk,
      tier: outcome.tier,
      preconditions: contract.preconditions,
      sideEffects: contract.sideEffects,
      effects,
      undoStrategy: contract.undoStrategy,
      verificationStrategy: contract.verificationStrategy,
      verification,
      sharedState,
      startedAt: input.startedAt,
      completedAt,
      durationMs: Math.max(0, completedAt - input.startedAt),
    },
  }
}

export function getActionState(): ActionSharedState {
  return { ...actionState }
}

export function getActionStateContext(): string {
  if (actionState.actionCount === 0) return ""
  return [
    "[Shared action state]",
    `last tool: ${actionState.lastTool} (${actionState.lastRisk}/${actionState.lastTier}) success=${actionState.lastSuccess}`,
    actionState.lastError ? `last error: ${actionState.lastError}` : "",
    actionState.lastReadPath ? `last read path: ${actionState.lastReadPath}` : "",
    actionState.lastWrittenPath ? `last written path: ${actionState.lastWrittenPath}` : "",
    actionState.lastArtifactPath ? `last staged artifact: ${actionState.lastArtifactPath}` : "",
    actionState.lastCommand ? `last command: ${actionState.lastCommand}` : "",
    actionState.lastUrl ? `last url: ${actionState.lastUrl}` : "",
    `last verification: ${actionState.lastVerificationStatus}`,
  ].filter(Boolean).join("\n")
}

export function inferPreconditions(name: string): string[] {
  if (name.includes("email")) return ["Email credentials are configured.", "Recipient and send/draft intent are clear."]
  if (name.includes("calendar")) return ["Calendar credentials are configured.", "Date/time details are unambiguous."]
  if (name === "browser_use_setup") return ["Python 3.11+ is available.", "Network is available to install packages."]
  if (name.includes("browser") || name === "web_search") return ["Network is available for web actions."]
  if (name.includes("resolve") || name.includes("premiere") || name.includes("photoshop")) return ["Target creative app is open with the intended project active."]
  if (["write_file", "edit_file", "patch", "apply_diff"].includes(name)) return ["Target path is known.", "Current file contents have been inspected."]
  if (name === "run_shell" || name === "run_shell_streaming") return ["Working directory is correct.", "Command intent and risk are understood."]
  if (name === "stage_artifact") return ["Artifact content is ready for user review."]
  if (name === "update_staged_artifact") return ["Staged artifact id exists.", "New status matches user intent."]
  return []
}

export function inferSideEffects(name: string): string[] {
  if (isReadOnlyTool(name)) return []
  if (name.includes("send") || name === "email_send") return ["External communication may be sent."]
  if (name.includes("delete") || name === "memory_delete") return ["Data may be deleted."]
  if (["write_file", "edit_file", "patch", "apply_diff", "create_document"].includes(name)) return ["Local files may change."]
  if (name === "stage_artifact") return ["A local review artifact may be created under ~/.marrow/staged."]
  if (name === "browser_use_setup") return ["A local Python virtual environment and browser runtime may be installed under ~/.marrow/browser-use."]
  if (["mouse_click", "keyboard_type", "computer_use", "browser_use"].includes(name)) return ["UI state may change."]
  if (name.includes("calendar_create")) return ["Calendar may be modified."]
  if (name === "run_shell" || name === "run_shell_streaming") return ["Shell command may modify local or external state depending on command."]
  return ["Local or app state may change."]
}

export function inferRequiresNetwork(name: string): boolean {
  return /\b(browser|web_search|email|calendar|send_message|mcp|image_generate)\b/.test(name)
}

export function inferExternalParty(name: string): boolean {
  return /\b(email_send|send_message|calendar_create_event|browser_use|browser_navigate)\b/.test(name)
}

export function inferUndoStrategy(name: string, risk: RiskLevel): string {
  if (name === "stage_artifact") return "Dismiss or delete the staged artifact."
  if (["write_file", "edit_file", "delete_file", "patch", "apply_diff"].includes(name)) return "Use audit undo payload or git diff when available."
  if (name === "clipboard_write") return "Restore previous clipboard value if undo payload exists."
  if (risk === "high") return "Stage first; require explicit approval; document manual rollback."
  return "Verify state and reverse with the corresponding tool when possible."
}

export function inferVerificationStrategy(name: string): string {
  if (["run_tests", "get_diagnostics"].includes(name)) return "Check command result and diagnostics output."
  if (["write_file", "edit_file", "patch", "apply_diff"].includes(name)) return "Read the changed file and run relevant diagnostics/tests."
  if (name.includes("email")) return "Confirm draft/send result and recipients."
  if (name.includes("calendar")) return "Read calendar event back after creation."
  if (name.includes("resolve") || name.includes("premiere")) return "Capture before/after project or timeline evidence."
  if (name === "stage_artifact") return "Read staged artifact path and confirm it contains reviewable content."
  if (name === "browser_use") return "Check returned browser result, final URL, screenshots, or page state."
  if (name === "browser_use_setup") return "Run browser_use_health and confirm packageReady=true."
  if (name === "run_shell" || name === "run_shell_streaming") return "Inspect exit/output; run a narrower verification command when modifying state."
  return "Inspect returned ToolResult success/data/error."
}

function verifyToolResult(
  name: string,
  input: Record<string, unknown>,
  result: ToolResult,
  contract: ActionContractRecord
): ActionResultEnvelope["verification"] {
  if (!result.success) {
    return {
      status: "failed",
      evidence: [result.error ?? "tool returned success=false"],
      next: "Diagnose the error before retrying or escalating.",
    }
  }

  const evidence = inferVerificationEvidence(name, input, result)
  const screenChange = screenChangeStatus(result)
  if (screenChange === false) {
    return {
      status: "needs_verification",
      evidence,
      next: "No visible screen change was detected. Inspect the screen, choose a more precise selector/grid cell, or try a different control path.",
    }
  }
  const needsDeepVerification =
    contract.riskTier !== "low" ||
    contract.sideEffects.length > 0 ||
    ["act_local", "act_external", "spend", "delete", "publish", "call"].includes(classifyActionOutcome(name, input).tier)

  if (needsDeepVerification && evidence.length === 0) {
    return {
      status: "needs_verification",
      evidence: [],
      next: contract.verificationStrategy,
    }
  }

  return {
    status: "verified",
    evidence: evidence.length ? evidence : ["tool returned success=true"],
    next: "Use this evidence in task success checks.",
  }
}

function inferVerificationEvidence(name: string, input: Record<string, unknown>, result: ToolResult): string[] {
  const evidence = new Set<string>()
  const data = result.data && typeof result.data === "object" ? result.data as Record<string, unknown> : {}
  if (result.undoPayload) evidence.add("undo payload available")
  if (typeof data["path"] === "string") evidence.add(`path: ${data["path"]}`)
  if (typeof data["id"] === "string") evidence.add(`id: ${data["id"]}`)
  if (typeof data["task_id"] === "string") evidence.add(`task id: ${data["task_id"]}`)
  if (name === "browser_use" && typeof data["result"] === "string") evidence.add(`browser result: ${String(data["result"]).slice(0, 240)}`)
  const verification = data["verification"] && typeof data["verification"] === "object"
    ? data["verification"] as Record<string, unknown>
    : null
  if (verification) {
    if (verification["changed"] === true) evidence.add("visible screen changed after action")
    if (verification["changed"] === false) evidence.add("no visible screen change detected after action")
    if (typeof verification["next"] === "string") evidence.add(String(verification["next"]).slice(0, 180))
  }
  if (data["browserState"]) evidence.add("browser state updated")
  if (name === "browser_use_setup" && data["health"]) evidence.add("browser-use setup returned health report")
  if (name === "stage_artifact" && typeof data["path"] === "string") evidence.add("staged artifact path returned")
  if (name === "run_tests" || name === "get_diagnostics") evidence.add("diagnostic tool completed")
  if (name === "run_shell" && /(?:test|tsc|build|lint|check|diagnostic)/i.test(String(input["command"] ?? input["cmd"] ?? ""))) evidence.add("verification command executed")
  if (isReadOnlyTool(name)) evidence.add("read-only observation completed")
  return [...evidence]
}

function screenChangeStatus(result: ToolResult): boolean | null {
  const data = result.data && typeof result.data === "object" ? result.data as Record<string, unknown> : {}
  const verification = data["verification"] && typeof data["verification"] === "object"
    ? data["verification"] as Record<string, unknown>
    : null
  if (!verification || typeof verification["changed"] !== "boolean") return null
  return verification["changed"]
}

function inferRuntimeEffects(name: string, input: Record<string, unknown>, result: ToolResult): string[] {
  if (!result.success) return []
  const effects = new Set<string>()
  for (const effect of inferSideEffects(name)) effects.add(effect)
  const data = result.data && typeof result.data === "object" ? result.data as Record<string, unknown> : {}
  const path = String(data["path"] ?? input["path"] ?? "")
  if (path && /(?:write|edit|patch|document|artifact|delete)/i.test(name)) effects.add(`Touched path: ${path}`)
  if (name === "run_shell" || name === "run_shell_streaming") effects.add(`Ran command: ${String(input["command"] ?? input["cmd"] ?? "").slice(0, 180)}`)
  if (name.includes("browser")) effects.add(`Browser action: ${name}`)
  return [...effects]
}

function updateActionState(input: {
  toolName: string
  input: Record<string, unknown>
  risk: RiskLevel
  tier: AutonomyTier
  result: ToolResult
  verificationStatus: ActionResultEnvelope["verification"]["status"]
}): Record<string, unknown> {
  const data = input.result.data && typeof input.result.data === "object" ? input.result.data as Record<string, unknown> : {}
  actionState.lastTool = input.toolName
  actionState.lastRisk = input.risk
  actionState.lastTier = input.tier
  actionState.lastSuccess = input.result.success
  actionState.lastError = input.result.error ?? ""
  actionState.lastVerificationStatus = input.verificationStatus
  actionState.actionCount += 1
  actionState.updatedAt = Date.now()

  const path = String(data["path"] ?? input.input["path"] ?? "")
  if (path && /(?:read|document|vision|video)/i.test(input.toolName)) actionState.lastReadPath = path
  if (path && /(?:write|edit|patch|document|artifact|delete|stage)/i.test(input.toolName)) actionState.lastWrittenPath = path
  if (input.toolName === "stage_artifact" && path) actionState.lastArtifactPath = path
  const command = String(input.input["command"] ?? input.input["cmd"] ?? "")
  if (command) actionState.lastCommand = command
  const url = String(data["url"] ?? input.input["url"] ?? "")
  if (url) actionState.lastUrl = url

  return {
    lastTool: actionState.lastTool,
    lastRisk: actionState.lastRisk,
    lastTier: actionState.lastTier,
    lastSuccess: actionState.lastSuccess,
    lastVerificationStatus: actionState.lastVerificationStatus,
    ...(actionState.lastError ? { lastError: actionState.lastError } : {}),
    ...(actionState.lastArtifactPath ? { lastArtifactPath: actionState.lastArtifactPath } : {}),
    ...(actionState.lastReadPath ? { lastReadPath: actionState.lastReadPath } : {}),
    ...(actionState.lastWrittenPath ? { lastWrittenPath: actionState.lastWrittenPath } : {}),
    ...(actionState.lastCommand ? { lastCommand: actionState.lastCommand } : {}),
    ...(actionState.lastUrl ? { lastUrl: actionState.lastUrl } : {}),
  }
}

function isReadOnlyTool(name: string): boolean {
  return (
    name.startsWith("read_") ||
    name.endsWith("_read") ||
    name.includes("query") ||
    name.includes("list") ||
    name.includes("search") ||
    ["screenshot", "find_element", "system_info", "get_diagnostics", "run_tests", "code_search", "resolve_info", "vision_analyze", "video_analyze"].includes(name)
  )
}

function stableHash(obj: unknown): string {
  try {
    const json = JSON.stringify(obj, Object.keys(obj as object).sort())
    let hash = 0
    for (let i = 0; i < json.length; i++) hash = ((hash << 5) - hash + json.charCodeAt(i)) | 0
    return Math.abs(hash).toString(36)
  } catch {
    return String(obj).slice(0, 80)
  }
}
