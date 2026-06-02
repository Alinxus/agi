import type { RiskLevel, ToolResult } from "../../../protocol/types.js"
import { requiresConfirmation as policyRequiresConfirmation } from "../trust/autonomy.js"
import { getActionContract, wrapToolResult } from "./action_schema.js"
import { requestApproval, type ApprovalRequest } from "./approval.js"
import type { ToolRegistry } from "./registry.js"

export interface ToolCallRequest {
  name: string
  input: Record<string, unknown>
}

export type ToolRouter = (name: string, input: Record<string, unknown>) => Promise<ToolResult>

export interface ToolRunnerOptions {
  registry: ToolRegistry
  routers: Record<string, ToolRouter>
  isDynamicTool: (name: string) => boolean
  executeDynamic: (name: string, input: Record<string, unknown>) => Promise<ToolResult>
}

export type ToolApprovalResult =
  | { allowed: true }
  | { allowed: false; toolName: string; reason: string; message: string }

export class ToolRunner {
  constructor(private readonly opts: ToolRunnerOptions) {}

  getRisk(name: string): RiskLevel {
    return this.opts.registry.risk(name)
  }

  async execute(name: string, input: Record<string, unknown>): Promise<ToolResult> {
    const startedAt = Date.now()
    const risk = this.getRisk(name)
    const router = this.opts.routers[name]
    if (router) {
      const result = await router(name, input)
      return wrapToolResult({ toolName: name, toolInput: input, risk, result, startedAt })
    }
    if (this.opts.isDynamicTool(name)) {
      const result = await this.opts.executeDynamic(name, input)
      return wrapToolResult({ toolName: name, toolInput: input, risk, result, startedAt })
    }
    return wrapToolResult({
      toolName: name,
      toolInput: input,
      risk,
      result: { success: false, error: `Unknown tool: ${name}` },
      startedAt,
    })
  }

  async requireApprovals(calls: ToolCallRequest[]): Promise<ToolApprovalResult> {
    for (const call of calls) {
      const risk = this.getRisk(call.name)
      if (!policyRequiresConfirmation(call.name, risk, call.input)) continue

      const request = this.buildApprovalRequest(call, risk)
      const approved = await requestApproval(request)
      if (!approved) {
        return {
          allowed: false,
          toolName: call.name,
          reason: request.reason,
          message: `Need your approval before running ${call.name}. ${request.reason}.`,
        }
      }
    }
    return { allowed: true }
  }

  buildApprovalRequest(call: ToolCallRequest, risk: RiskLevel = this.getRisk(call.name)): ApprovalRequest {
    const metadata = this.opts.registry.get(call.name)
    const contract = getActionContract(call.name, risk)
    const summary = `${call.name}(${JSON.stringify(call.input).slice(0, 500)})`
    const reason = `${call.name} is ${risk}-risk or has an external/destructive outcome under the current autonomy policy`
    return {
      cmd: summary,
      reason,
      title: `Review ${call.name}`,
      summary,
      risk,
      toolName: call.name,
      input: call.input,
      sideEffects: metadata?.sideEffects.length ? metadata.sideEffects : sideEffectsForApproval(call.name),
      dataInvolved: dataForApproval(call.input),
      rollback: contract.undoStrategy,
      verification: contract.verificationStrategy,
      approveLabel: `Approve ${call.name}`,
    }
  }
}

function sideEffectsForApproval(toolName: string): string[] {
  if (/email|send|message|calendar/.test(toolName)) return ["External communication or commitments may change."]
  if (/delete|kill|power/.test(toolName)) return ["Work or local data may be disrupted."]
  if (/shell|patch|write|keyboard|mouse|click|type|app_launch/.test(toolName)) return ["Local files, apps, or UI state may change."]
  return ["Local or external state may change."]
}

function dataForApproval(input: Record<string, unknown>): string[] {
  return Object.entries(input)
    .filter(([, value]) => typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    .slice(0, 6)
    .map(([key, value]) => `${key}: ${String(value).slice(0, 120)}`)
}
